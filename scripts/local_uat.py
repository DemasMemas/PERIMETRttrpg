"""Локальная копия PostgreSQL для ручной проверки игры на Windows."""

import argparse
from contextlib import contextmanager, closing
from datetime import datetime, timezone
import json
import locale
import msvcrt
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[1]
PRIVATE = ROOT / '.private-testing' / 'uat'
DATA = PRIVATE / 'postgres'
ACCESS = PRIVATE / 'access.json'
ENABLED = PRIVATE / 'enabled'
HOST = '127.0.0.1'
PG_PORT = 55439
APP_PORT = 5500
DATABASE = 'ttrpg_uat'
ADMIN = 'uat_admin'
APP_USER = 'uat_app'


def postgres_bin():
    installed = Path(os.environ.get('ProgramFiles', r'C:\Program Files')) / 'PostgreSQL'
    versions = sorted(
        (path for path in installed.glob('*') if path.name.isdecimal()),
        key=lambda path: int(path.name),
        reverse=True,
    )
    on_path = shutil.which('initdb.exe')
    candidates = [path / 'bin' for path in versions]
    if on_path:
        candidates.insert(0, Path(on_path).parent)
    for candidate in candidates:
        if all((candidate / f'{tool}.exe').is_file()
               for tool in ('initdb', 'pg_ctl', 'pg_dump', 'pg_restore')):
            return candidate
    raise RuntimeError('Не найдены локальные утилиты PostgreSQL.')


def tool(bin_dir, name, *args, env=None, data=None, check=True):
    result = subprocess.run(
        [str(bin_dir / f'{name}.exe'), *args],
        cwd=ROOT, env=env, input=data, capture_output=True,
    )
    if check and result.returncode:
        message = f'{name} завершился с кодом {result.returncode}.'
        if name in {'initdb', 'pg_ctl'} and result.stderr:
            message += ' ' + result.stderr.decode(locale.getpreferredencoding(False), errors='replace').strip()
        # Вывод pg_dump и pg_restore может содержать данные из таблиц.
        raise RuntimeError(message)
    return result


def pg_environment(host, port, database, username, password, *, readonly=False):
    env = {key: value for key, value in os.environ.items() if not key.upper().startswith('PG')}
    env.update(PGHOST=host, PGPORT=str(port), PGDATABASE=database, PGUSER=username,
               PGPASSWORD=password, PGCONNECT_TIMEOUT='5', PGCLIENTENCODING='UTF8')
    if readonly:
        env['PGOPTIONS'] = '-c default_transaction_read_only=on'
    return env


@contextmanager
def operation_lock():
    with (PRIVATE / 'operation.lock').open('a+b') as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            yield False
        else:
            try:
                yield True
            finally:
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def load_access():
    if not ACCESS.exists():
        access = {
            name: secrets.token_urlsafe(32)
            for name in ('admin_password', 'database_password', 'login_password', 'app_secret')
        }
        with ACCESS.open('x', encoding='utf-8') as file:
            json.dump(access, file)
    return json.loads(ACCESS.read_text(encoding='utf-8'))


@contextmanager
def local_postgres(bin_dir, access):
    if not (DATA / 'PG_VERSION').exists():
        password_file = PRIVATE / 'initdb-password'
        password_file.write_text(access['admin_password'] + '\n', encoding='ascii')
        try:
            tool(bin_dir, 'initdb', '-D', str(DATA), '-U', ADMIN,
                 '-A', 'scram-sha-256', '-E', 'UTF8', '--no-locale',
                 '--no-instructions', f'--pwfile={password_file}')
        finally:
            password_file.unlink(missing_ok=True)

    running = tool(bin_dir, 'pg_ctl', '-D', str(DATA), 'status', check=False).returncode == 0
    try:
        if not running:
            # postgres.exe наследует дескрипторы pg_ctl, поэтому вывод не направляется в PIPE.
            with (PRIVATE / 'postgres-control.log').open('ab') as log:
                started = subprocess.run(
                    [str(bin_dir / 'pg_ctl.exe'), '-D', str(DATA), '-l', str(PRIVATE / 'postgres.log'),
                     '-o', f'-h {HOST} -p {PG_PORT}', '-w', '-t', '20', 'start'],
                    stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                    # Ctrl+C окна приложения не должен убивать процессы БД.
                    creationflags=subprocess.CREATE_NEW_PROCESS_GROUP,
                )
            if started.returncode:
                raise RuntimeError('Не запустился локальный PostgreSQL. Подробности в postgres-control.log.')
        yield
    finally:
        if not running and (DATA / 'postmaster.pid').is_file():
            print('UAT: остановка тестового PostgreSQL...', flush=True)
            tool(bin_dir, 'pg_ctl', '-D', str(DATA), '-m', 'fast', '-w', '-t', '20', 'stop')
            print('UAT: тестовый PostgreSQL остановлен.', flush=True)


def source_environment():
    from sqlalchemy.engine import make_url
    from app.config import DevelopmentConfig

    url = make_url(DevelopmentConfig.SQLALCHEMY_DATABASE_URI)
    if (url.get_backend_name() != 'postgresql'
            or url.host not in {'localhost', '127.0.0.1', '::1'}
            or url.port == PG_PORT or url.database == DATABASE
            or not url.database or not url.username):
        raise RuntimeError('Для UAT ожидается отдельная локальная база разработки PostgreSQL.')
    return pg_environment(url.host, url.port or 5432, url.database, url.username,
                          url.password or '', readonly=True)


def connect(database, username, password):
    import psycopg2

    return psycopg2.connect(host=HOST, port=PG_PORT, dbname=database, user=username,
                            password=password, connect_timeout=5)


def refresh(bin_dir, access):
    from psycopg2 import sql
    from werkzeug.security import generate_password_hash

    source = tool(bin_dir, 'pg_dump', '--format=custom', '--no-password',
                  '--lock-wait-timeout=4s', env=source_environment()).stdout
    suffix = uuid4().hex
    stage = sql.Identifier(f'uat_stage_{suffix}')
    previous = sql.Identifier(f'uat_previous_{suffix}')
    target = sql.Identifier(DATABASE)
    with closing(connect('postgres', ADMIN, access['admin_password'])) as admin:
        admin.autocommit = True
        with admin.cursor() as cursor:
            cursor.execute('SHOW data_directory')
            if Path(cursor.fetchone()[0]).resolve() != DATA.resolve():
                raise RuntimeError('Подключение не ведёт к выделенному экземпляру UAT.')
            cursor.execute('SELECT 1 FROM pg_roles WHERE rolname = %s', (APP_USER,))
            if not cursor.fetchone():
                cursor.execute(
                    sql.SQL('CREATE ROLE {} LOGIN PASSWORD %s').format(sql.Identifier(APP_USER)),
                    (access['database_password'],),
                )
            cursor.execute(sql.SQL('CREATE DATABASE {} OWNER {}').format(stage, sql.Identifier(APP_USER)))
            try:
                env = pg_environment(HOST, PG_PORT, stage.string, APP_USER, access['database_password'])
                tool(bin_dir, 'pg_restore', '--single-transaction', '--no-owner', '--no-privileges',
                     '--no-password', '-d', stage.string, env=env, data=source)
                with closing(connect(stage.string, APP_USER, access['database_password'])) as copy:
                    with copy, copy.cursor() as copied:
                        copied.execute(
                            "UPDATE public.users SET password_hash = %s, "
                            "email = 'uat-' || id || '@example.invalid'",
                            (generate_password_hash(access['login_password']),),
                        )
                        copied.execute("UPDATE public.pda_accounts SET password_hash = '!'")
                        copied.execute('CREATE SCHEMA local_uat')
                        copied.execute('CREATE TABLE local_uat.snapshot (captured_at timestamptz NOT NULL)')
                        copied.execute('INSERT INTO local_uat.snapshot VALUES (%s)', (datetime.now(timezone.utc),))
                cursor.execute('SELECT 1 FROM pg_database WHERE datname = %s', (DATABASE,))
                replace = cursor.fetchone() is not None
                admin.autocommit = False
                try:
                    with admin:
                        if replace:
                            cursor.execute(sql.SQL('ALTER DATABASE {} RENAME TO {}').format(target, previous))
                        cursor.execute(sql.SQL('ALTER DATABASE {} RENAME TO {}').format(stage, target))
                finally:
                    admin.autocommit = True
                if replace:
                    cursor.execute(sql.SQL('DROP DATABASE {}').format(previous))
            finally:
                cursor.execute(sql.SQL('DROP DATABASE IF EXISTS {}').format(stage))
    print('UAT: копия локальной базы обновлена.', flush=True)


def uat_connection_pool(shutdown_timeout=3):
    import eventlet

    class UatConnectionPool(eventlet.GreenPool):
        def waitall(self):
            # WSGI вызывает waitall при остановке. WebSocket сам может не закрыться.
            print('UAT: завершение соединений приложения...', flush=True)
            with eventlet.Timeout(shutdown_timeout, False):
                super().waitall()
            if self.running():
                print('UAT: закрытие оставшихся соединений.', flush=True)
                for connection in list(self.coroutines_running):
                    connection.kill()
            super().waitall()

    return UatConnectionPool()


@contextmanager
def uat_server_options(async_mode):
    if async_mode != 'eventlet':
        yield {}
        return
    import eventlet

    def wake_for_console_signal():
        # На Windows длинный select задерживает обработку Ctrl+C в тихом сервере.
        while True:
            eventlet.sleep(0.2)

    wakeup = eventlet.spawn(wake_for_console_signal)
    try:
        yield {'custom_pool': uat_connection_pool()}
    finally:
        wakeup.kill()


def serve(access):
    from flask_migrate import upgrade
    from sqlalchemy import text
    from sqlalchemy.engine import URL
    from app import create_app, db, socketio
    from app.config import DevelopmentConfig, config_by_name

    class UatConfig(DevelopmentConfig):
        DEBUG = False
        LOG_TO_FILE = False
        SECRET_KEY = JWT_SECRET_KEY = access['app_secret']
        SQLALCHEMY_DATABASE_URI = URL.create(
            'postgresql+psycopg2', username=APP_USER, password=access['database_password'],
            host=HOST, port=PG_PORT, database=DATABASE,
        )

    config_by_name['local_uat'] = UatConfig
    app = create_app('local_uat')

    def identity():
        with db.engine.connect() as connection:
            database, port = connection.execute(
                text("SELECT current_database(), current_setting('port')")
            ).one()
            if database != DATABASE or int(port) != PG_PORT:
                raise RuntimeError('Приложение подключилось за пределами UAT.')
            captured = connection.execute(text('SELECT captured_at FROM local_uat.snapshot')).scalar_one()
        return {'database': database, 'snapshot_utc': captured.astimezone(timezone.utc).isoformat()}

    with app.app_context():
        identity()
        upgrade(directory=str(ROOT / 'migrations'))
    app.get('/__uat_identity')(identity)
    print(f'UAT: http://{HOST}:{APP_PORT}', flush=True)
    try:
        with uat_server_options(socketio.async_mode) as options:
            socketio.run(app, host=HOST, port=APP_PORT, debug=False, use_reloader=False,
                         allow_unsafe_werkzeug=True, **options)
    finally:
        with app.app_context():
            db.session.remove()
            db.engine.dispose()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('setup', 'refresh', 'serve'))
    args = parser.parse_args()
    if args.action != 'setup' and not ENABLED.is_file():
        parser.error('Сначала выполни setup.')
    sys.path.insert(0, str(ROOT))
    PRIVATE.mkdir(parents=True, exist_ok=True)
    try:
        with operation_lock() as locked:
            if not locked:
                print('UAT: стенд занят. Копия будет обновлена при следующем запуске или вручную.')
                return 0 if args.action == 'refresh' else 1
            access = load_access()
            bin_dir = postgres_bin()
            with local_postgres(bin_dir, access):
                if args.action == 'serve':
                    serve(access)
                else:
                    refresh(bin_dir, access)
                    ENABLED.touch()
    except KeyboardInterrupt:
        return 0
    except Exception as error:
        detail = str(error) if type(error) is RuntimeError else type(error).__name__
        print(f'UAT: {detail}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())

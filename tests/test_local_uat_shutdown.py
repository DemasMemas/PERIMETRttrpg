"""Завершение UAT без подключения к рабочей или тестовой БД."""
from contextlib import redirect_stdout
import importlib.util
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('local_uat_shutdown_test', ROOT / 'scripts/local_uat.py')
uat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(uat)


class UatShutdownTests(unittest.TestCase):
    def test_console_wakeup_is_cleaned_up_on_interruption(self):
        import eventlet

        tasks = []
        spawn = eventlet.spawn

        def tracked_spawn(*args, **kwargs):
            task = spawn(*args, **kwargs)
            tasks.append(task)
            return task

        with patch.object(eventlet, 'spawn', side_effect=tracked_spawn):
            with self.assertRaises(KeyboardInterrupt):
                with uat.uat_server_options('eventlet') as options:
                    self.assertIn('custom_pool', options)
                    eventlet.sleep(0)
                    self.assertFalse(tasks[0].dead)
                    raise KeyboardInterrupt
        self.assertTrue(tasks[0].dead)

    def test_other_async_modes_do_not_receive_eventlet_options(self):
        with uat.uat_server_options('threading') as options:
            self.assertEqual(options, {})

    def test_finished_requests_are_not_cancelled(self):
        import eventlet

        completed = []
        pool = uat.uat_connection_pool(shutdown_timeout=0.2)
        request = pool.spawn(lambda: (eventlet.sleep(0.01), completed.append(True)))
        with redirect_stdout(io.StringIO()):
            pool.waitall()
        self.assertEqual(completed, [True])
        self.assertTrue(request.dead)
        self.assertEqual(pool.running(), 0)

    def test_stuck_connection_is_closed_after_grace_period(self):
        import eventlet

        closed = []

        def connection():
            try:
                eventlet.Event().wait()
            finally:
                closed.append(True)

        pool = uat.uat_connection_pool(shutdown_timeout=0.02)
        pool.spawn(connection)
        eventlet.sleep(0)
        with redirect_stdout(io.StringIO()), eventlet.Timeout(1):
            pool.waitall()
        self.assertEqual(closed, [True])
        self.assertEqual(pool.running(), 0)

    def test_postgres_start_is_protected_from_console_ctrl_c(self):
        with tempfile.TemporaryDirectory() as directory:
            data = Path(directory)
            (data / 'PG_VERSION').touch()
            (data / 'postmaster.pid').touch()
            calls = []

            def tool(_bin, name, *args, **kwargs):
                calls.append((name, args))
                return type('Result', (), {'returncode': 1 if 'status' in args else 0})()

            with patch.object(uat, 'DATA', data), patch.object(uat, 'PRIVATE', data), \
                    patch.object(uat, 'tool', side_effect=tool), \
                    patch.object(uat.subprocess, 'run') as run, redirect_stdout(io.StringIO()):
                run.return_value.returncode = 0
                with uat.local_postgres(Path('postgres-bin'), {}):
                    pass
            self.assertEqual(run.call_args.kwargs['creationflags'], uat.subprocess.CREATE_NEW_PROCESS_GROUP)
            self.assertEqual(calls[-1], ('pg_ctl', ('-D', str(data), '-m', 'fast', '-w', '-t', '20', 'stop')))

    def test_already_running_postgres_is_not_stopped(self):
        with tempfile.TemporaryDirectory() as directory:
            data = Path(directory)
            (data / 'PG_VERSION').touch()
            (data / 'postmaster.pid').touch()
            with patch.object(uat, 'DATA', data), patch.object(uat, 'PRIVATE', data), \
                    patch.object(uat, 'tool') as tool, patch.object(uat.subprocess, 'run') as run:
                tool.return_value.returncode = 0
                with uat.local_postgres(Path('postgres-bin'), {}):
                    pass
            run.assert_not_called()
            self.assertEqual(tool.call_count, 1)
            self.assertEqual(tool.call_args.args[-1], 'status')


if __name__ == '__main__':
    unittest.main()

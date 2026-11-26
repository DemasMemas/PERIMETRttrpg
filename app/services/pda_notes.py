"""Текстовые файлы аккаунта и снимок заметки на момент отправки."""

from uuid import UUID

from app.extensions import db
from app.models import PdaAccount
from app.services.exceptions import ConflictError, NotFoundError, ValidationError


NOTE_LIMIT = 32
TITLE_LIMIT = 80
BODY_LIMIT = 10_000


def files(account, *, metadata_only=False):
    if account is None:
        return []
    notes = account.note_files or []
    if account.notes:
        notes = [{'id': 'legacy', 'title': 'Прежняя заметка', 'body': account.notes, 'version': 1}, *notes]
    if metadata_only:
        return [{'id': note['id'], 'title': note['title']} for note in notes]
    return notes


def attachment(account, note_id):
    note = _find(account, note_id)
    return {'title': note['title'], 'body': note['body']}


def _find(account, identity):
    note = next((note for note in files(account) if note['id'] == identity), None)
    if note is None:
        raise NotFoundError('Заметка не найдена в файлах этого аккаунта')
    return note


def _new_id(value):
    try:
        if not isinstance(value, str) or len(value) != 36 or str(UUID(value)) != value:
            raise ValueError
    except ValueError as exc:
        raise ValidationError('Не удалось определить новую заметку') from exc
    return value


def change(account, operation, payload):
    if account is None:
        raise ValidationError('Войдите в аккаунт КПК, чтобы работать с заметками')
    account = db.session.get(PdaAccount, account.id, with_for_update=True, populate_existing=True)
    identity = payload.get('note_id')
    previous = next((note for note in files(account) if note['id'] == identity), None)
    if operation == 'note_delete':
        if previous is None:
            return
        if payload.get('version') != previous['version']:
            raise ConflictError('Заметку уже изменили. Откройте её заново.')
        if identity == 'legacy':
            account.notes = ''
        else:
            account.note_files = [note for note in account.note_files if note['id'] != identity]
        return

    title, body = payload.get('title'), payload.get('body')
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= TITLE_LIMIT:
        raise ValidationError('Название заметки должно содержать от 1 до 80 символов')
    if not isinstance(body, str) or not body.strip() or len(body) > BODY_LIMIT:
        raise ValidationError('Текст заметки должен содержать от 1 до 10 000 символов')
    version = payload.get('version')
    if previous:
        if previous['title'] == title.strip() and previous['body'] == body:
            return
        if type(version) is not int or version != previous['version']:
            raise ConflictError('Заметку уже изменили. Откройте её заново.')
    else:
        if identity == 'legacy' and any(note['id'] == payload.get('replacement_id')
                and note['title'] == title.strip() and note['body'] == body for note in account.note_files or []):
            return
        if version is not None:
            raise NotFoundError('Заметка больше не существует')
        if len(files(account)) >= NOTE_LIMIT:
            raise ValidationError('В аккаунте уже 32 заметки')
    if identity == 'legacy':
        # У старого поля нет заголовка. При первом редактировании оно становится обычным файлом.
        identity = payload.get('replacement_id')
        if any(note['id'] == identity for note in account.note_files or []):
            raise ConflictError('Идентификатор новой заметки уже занят')
        account.notes = ''
    note = {'id': _new_id(identity), 'title': title.strip(), 'body': body,
            'version': previous['version'] + 1 if previous else 1}
    account.note_files = [note, *(entry for entry in account.note_files or [] if entry['id'] != identity)]

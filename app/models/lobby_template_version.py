"""Неизменные серверные правила выданных предметов комнаты."""
from datetime import datetime, timezone

from app.extensions import db


class LobbyItemTemplateVersion(db.Model):
    __tablename__ = 'lobby_item_template_versions'

    id = db.Column(db.Integer, primary_key=True)
    lobby_id = db.Column(db.Integer, db.ForeignKey('lobbies.id', ondelete='CASCADE'), nullable=False)
    # История остаётся после удаления шаблона из каталога.
    template_id = db.Column(db.Integer, nullable=False)
    snapshot = db.Column(db.JSON, nullable=False)
    origin_key = db.Column(db.String(64), nullable=True)
    created_at = db.Column(db.DateTime, nullable=False, default=lambda: datetime.now(timezone.utc))
    __table_args__ = (db.Index('ix_lobby_template_versions_source', 'lobby_id', 'template_id', 'id'),)

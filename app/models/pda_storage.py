"""Галерея и метки физического КПК."""

from sqlalchemy.orm import deferred

from app.extensions import db


class PdaStorageEntry(db.Model):
    __tablename__ = 'pda_storage_entries'

    lobby_id = db.Column(db.Integer, db.ForeignKey('lobbies.id', ondelete='CASCADE'), primary_key=True)
    device_id = db.Column(db.String(100), primary_key=True)
    id = db.Column(db.String(36), primary_key=True)
    kind = db.Column(db.String(8), nullable=False)
    title = db.Column(db.String(80), nullable=False)
    game_minute = db.Column(db.Integer, nullable=False)
    x = db.Column(db.Integer)
    y = db.Column(db.Integer)
    image = deferred(db.Column(db.LargeBinary))

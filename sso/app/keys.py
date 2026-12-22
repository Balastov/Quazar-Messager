"""Ключ подписи id_token (RS256) и его открытая часть для /jwks.

Ключ лежит в файле (SSO_SIGNING_KEY_FILE). Нет файла — создаём новый 2048-битный и сохраняем
с правами 600. Потеря ключа не страшна: id_token живёт минуты, OWUI заново берёт /jwks при входе.
"""

from __future__ import annotations

import base64
import hashlib
import os
from functools import lru_cache
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa


def _b64(number: int) -> str:
    raw = number.to_bytes((number.bit_length() + 7) // 8, "big")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


class SigningKey:
    def __init__(self, private_key: rsa.RSAPrivateKey) -> None:
        self.private_key = private_key
        numbers = private_key.public_key().public_numbers()
        self.public_jwk = {"kty": "RSA", "use": "sig", "alg": "RS256", "n": _b64(numbers.n), "e": _b64(numbers.e)}
        # kid — отпечаток открытого ключа: при смене ключа меняется сам.
        thumb = hashlib.sha256(f'{{"e":"{self.public_jwk["e"]}","kty":"RSA","n":"{self.public_jwk["n"]}"}}'.encode())
        self.kid = base64.urlsafe_b64encode(thumb.digest()).rstrip(b"=").decode()
        self.public_jwk["kid"] = self.kid


def load_or_create(path: str) -> SigningKey:
    file = Path(path)
    if file.exists():
        key = serialization.load_pem_private_key(file.read_bytes(), password=None)
        if not isinstance(key, rsa.RSAPrivateKey):
            raise ValueError("Ключ подписи шлюза должен быть RSA")
        return SigningKey(key)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                            serialization.NoEncryption())
    file.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as out:
        out.write(pem)
    return SigningKey(key)


@lru_cache(maxsize=1)
def signing_key() -> SigningKey:
    from app.config import settings

    return load_or_create(settings.SIGNING_KEY_FILE)

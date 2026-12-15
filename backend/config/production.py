import os
import secrets
from .settings import *

DEBUG = False

_is_readonly = os.environ.get("DJANGO_READ_ONLY") == "1" or os.environ.get("VERCEL") == "1"

SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY") or os.environ.get("SECRET_KEY")
if not SECRET_KEY:
    if _is_readonly:
        # Stateless read-only API: generate an ephemeral per-instance CSPRNG key if unset.
        SECRET_KEY = secrets.token_urlsafe(50)
    else:
        raise RuntimeError("DJANGO_SECRET_KEY environment variable must be set in production.")

if _is_readonly:
    INSTALLED_APPS = [
        "django.contrib.auth",
        "django.contrib.contenttypes",
        "rest_framework",
        "corsheaders",
        "flood",
    ]
    MIDDLEWARE = [
        "corsheaders.middleware.CorsMiddleware",
        "django.middleware.security.SecurityMiddleware",
        "django.middleware.common.CommonMiddleware",
        "django.middleware.clickjacking.XFrameOptionsMiddleware",
    ]
    TEMPLATES = [{"BACKEND": "django.template.backends.django.DjangoTemplates", "APP_DIRS": False, "OPTIONS": {}}]
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": ":memory:",
        }
    }

_hosts = [
    h.strip()
    for h in os.environ.get("DJANGO_ALLOWED_HOSTS", "").split(",")
    if h.strip()
]
for _env_key in ("VERCEL_URL", "VERCEL_BRANCH_URL", "VERCEL_PROJECT_PRODUCTION_URL"):
    _val = os.environ.get(_env_key, "").strip()
    if _val and _val not in _hosts:
        _hosts.append(_val)
if os.environ.get("VERCEL") == "1" and ".vercel.app" not in _hosts:
    _hosts.append(".vercel.app")
ALLOWED_HOSTS = _hosts or ["localhost", "127.0.0.1"]

CORS_ALLOW_ALL_ORIGINS = False
_cors = [
    h.strip().rstrip("/")
    for h in os.environ.get("DJANGO_CORS_ORIGINS", "http://localhost:5173").split(",")
    if h.strip()
]
for _env_key in ("VERCEL_URL", "VERCEL_BRANCH_URL", "VERCEL_PROJECT_PRODUCTION_URL"):
    _val = os.environ.get(_env_key, "").strip()
    if _val:
        _origin = f"https://{_val}"
        if _origin not in _cors:
            _cors.append(_origin)
CORS_ALLOWED_ORIGINS = _cors

_csrf = [
    h.strip().rstrip("/")
    for h in os.environ.get("DJANGO_CSRF_TRUSTED_ORIGINS", "").split(",")
    if h.strip()
]
for _origin in CORS_ALLOWED_ORIGINS:
    if _origin.startswith(("http://", "https://")) and _origin not in _csrf:
        _csrf.append(_origin)
CSRF_TRUSTED_ORIGINS = _csrf

SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
USE_X_FORWARDED_HOST = True
SECURE_SSL_REDIRECT = os.environ.get("DJANGO_SECURE_SSL_REDIRECT", "0") == "1"
SESSION_COOKIE_SECURE = True
CSRF_COOKIE_SECURE = True
SECURE_CONTENT_TYPE_NOSNIFF = True
X_FRAME_OPTIONS = "DENY"

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_THROTTLE_CLASSES": ["rest_framework.throttling.AnonRateThrottle"],
    "DEFAULT_THROTTLE_RATES": {"anon": "120/min"},
}

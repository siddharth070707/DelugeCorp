from django.conf import settings
from django.contrib import admin
from django.urls import include, path

urlpatterns = [path("api/", include("flood.urls"))]
if settings.DEBUG:
    urlpatterns.insert(0, path("admin/", admin.site.urls))

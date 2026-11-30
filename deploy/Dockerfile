FROM nginx:1.30.5-alpine3.24

COPY site/ /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/conf.d/default.conf
RUN find /usr/share/nginx/html -type d -exec chmod 755 {} \; \
    && find /usr/share/nginx/html -type f -exec chmod 644 {} \; \
    && chmod 644 /etc/nginx/conf.d/default.conf

USER nginx
RUN test -x /usr/share/nginx/html \
    && test -r /usr/share/nginx/html/index.html \
    && test -r /usr/share/nginx/html/assets/night.wav
USER root

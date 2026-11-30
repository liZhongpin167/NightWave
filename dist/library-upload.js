(function () {
  'use strict';

  var button = document.getElementById('upload-library');
  var input = document.getElementById('upload-song-file');
  var status = document.getElementById('upload-status');
  if (!button || !input || !status) return;

  var supported = new Set(['mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'aiff']);
  var tokenKey = 'nightwave-upload-key-session-v1';

  function say(message, error) {
    status.textContent = message;
    if (window.Nightwave && typeof window.Nightwave.notify === 'function') {
      window.Nightwave.notify(message, error ? 'error' : 'info');
    }
  }

  fetch('/api/upload-status', { cache: 'no-store', credentials: 'same-origin' })
    .then(function (response) { return response.ok ? response.json() : null; })
    .then(function (data) { button.hidden = !data || data.enabled !== true; })
    .catch(function () { button.hidden = true; });

  button.addEventListener('click', function () { input.click(); });
  input.addEventListener('change', function () {
    var file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    var extension = file.name.split('.').pop().toLowerCase();
    if (!supported.has(extension)) {
      say('只支持 MP3、FLAC、WAV、M4A、AAC、OGG、OPUS 和 AIFF。', true);
      return;
    }
    if (file.size > 512 * 1024 * 1024) {
      say('文件超过 512 MiB，暂不支持上传。', true);
      return;
    }

    var key = '';
    try { key = sessionStorage.getItem(tokenKey) || ''; } catch (_) { /* Ask for the key below. */ }
    if (!key) {
      key = window.prompt('请输入服务器管理员设置的上传密钥');
      if (!key) return;
      try { sessionStorage.setItem(tokenKey, key); } catch (_) { /* Keep it for this request only. */ }
    }

    button.disabled = true;
    say('正在上传 ' + file.name + '…');
    fetch('/api/upload?name=' + encodeURIComponent(file.name), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Nightwave-Action': 'upload',
        'X-Nightwave-Upload-Key': key
      },
      body: file
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok) {
          if (response.status === 401) {
            try { sessionStorage.removeItem(tokenKey); } catch (_) { /* Ignore unavailable storage. */ }
          }
          throw new Error(data.error || ('HTTP ' + response.status));
        }
        return data;
      });
    }).then(function (data) {
      say('已上传并加入曲库：' + (data.track && data.track.title ? data.track.title : file.name));
      if (window.Nightwave && typeof window.Nightwave.refresh === 'function') return window.Nightwave.refresh();
    }).catch(function (error) {
      say('上传失败：' + (error && error.message ? error.message : '请稍后重试'), true);
    }).finally(function () {
      button.disabled = false;
    });
  });
}());

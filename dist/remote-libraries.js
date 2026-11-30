(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const button = $('#library-sources');
  if (!button) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'remote-library-dialog';
  dialog.className = 'listening-dialog remote-library-dialog';
  dialog.setAttribute('aria-labelledby', 'remote-library-title');
  dialog.innerHTML = `<header class="panel-header"><div><span class="panel-eyebrow">NIGHTWAVE LIBRARIES</span><h2 id="remote-library-title">曲库来源</h2></div><button class="icon-button" type="button" data-source-close aria-label="关闭曲库来源"><svg class="icon"><use href="#i-close"/></svg></button></header>
    <p class="source-intro">连接其他设备的音乐文件夹，或切换回本机曲库。支持 SFTP、FTP 和 SMB。</p>
    <p id="source-feedback" class="source-feedback" role="status" aria-live="polite" hidden></p>
    <div id="source-list" class="source-list" aria-label="已添加的曲库"></div>
    <details class="source-add" open><summary>添加远程曲库</summary><form id="source-form" autocomplete="off">
      <div class="source-form-grid">
        <label class="source-field source-wide">曲库名称<input name="name" required maxlength="80" placeholder="例如：家里的 NAS"></label>
        <label class="source-field">连接方式<select name="protocol"><option value="sftp">SFTP</option><option value="ftp">FTP</option><option value="smb">SMB</option></select></label>
        <label class="source-field">端口<input name="port" type="number" min="1" max="65535" required value="22" inputmode="numeric"></label>
        <label class="source-field source-wide">设备地址<input name="host" required maxlength="253" placeholder="192.168.1.20 或设备名称" autocapitalize="none" spellcheck="false"></label>
        <label class="source-field source-wide" id="source-share-field" hidden>共享名称<input name="share" maxlength="200" placeholder="例如 Music，不含路径分隔符" autocapitalize="none" spellcheck="false"></label>
        <label class="source-field source-wide"><span id="source-path-label">音乐文件夹路径</span><input name="path" required maxlength="2000" value="/" placeholder="/music" autocapitalize="none" spellcheck="false"></label>
        <label class="source-field source-wide">读取方式<select name="readingMode"><option value="on-demand">直接读取远程音乐（不下载整库）</option><option value="cached">同步到本地缓存（离线可用）</option></select></label>
        <label class="source-field">用户名<input name="username" maxlength="200" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
        <label class="source-field">密码<input name="password" type="password" maxlength="1000" autocomplete="new-password"></label>
        <label class="source-field">自动同步（分钟，0 关闭）<input name="syncInterval" type="number" min="0" max="10080" value="0"></label>
        <label class="source-field"><span>重启后自动连接</span><span><input name="rememberCredentials" type="checkbox"> 记住凭据（服务器加密保存）</span></label>
      </div>
      <p class="source-note" id="source-protocol-note">设备需要开启 SFTP 服务。路径填写远程账号可读取的音乐目录。</p>
      <p class="source-note">默认只在内存保存密码；勾选记住凭据后可在重启后自动连接。已缓存歌曲仍可播放。直接读取模式只扫描目录和标签，播放时读取远端音频；本地缓存模式才下载整库。远程原文件不会被修改。</p>
      <button class="soft-button primary-button" id="source-add-submit" type="submit"><svg class="icon"><use href="#i-plus"/></svg>添加并同步</button>
    </form></details>`;
  document.body.append(dialog);
  const form = $('#source-form');
  let snapshot = { sources: [], active: 'local' }, timer = 0, busy = false, openFocus;
  const rebuilding = new Set();
  const statuses = { syncing: '正在同步', ready: '可用', error: '连接失败', idle: '待同步', testing: '正在测试', connecting: '正在连接', needs_credentials: '需要重新连接', paused: '已暂停', cancelling: '正在取消', cancelled: '已取消' };
  function node(tag, className, content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== undefined) element.textContent = content;
    return element;
  }
  function feedback(message, error = false) {
    const output = $('#source-feedback');
    output.textContent = message || '';
    output.hidden = !message;
    output.classList.toggle('error', error);
  }
  async function request(path, options = {}) {
    const response = await fetch(`/api/sources${path}`, { cache: 'no-store', ...options, headers: { 'Content-Type': 'application/json', ...(options.method && options.method !== 'GET' ? { 'X-Nightwave-Action': 'sources' } : {}), ...options.headers } });
    let payload;
    try { payload = await response.json(); } catch { payload = {}; }
    if (!response.ok) {
      if (response.status === 404 || response.status === 501) throw new Error('当前后端尚未支持远程曲库，请安装包含曲库服务的完整升级包。');
      throw new Error(payload.error || payload.message || `曲库请求失败（${response.status}）`);
    }
    return payload;
  }
  function setBusy(value) {
    busy = value;
    dialog.setAttribute('aria-busy', String(value));
    dialog.querySelectorAll('button:not([data-source-close])').forEach(item => { item.disabled = value; });
  }
  function renderSources() {
    const list = $('#source-list');
    list.replaceChildren();
    let items = Array.isArray(snapshot.sources) ? snapshot.sources : [];
    if (!items.some(source => source.id === 'local')) items = [{ id: 'local', name: '本机曲库', protocol: 'local', status: 'ready' }, ...items];
    for (const source of items) {
      const active = window.NightwaveDeviceSource.get() === source.id;
      const card = node('section', `source-card${active ? ' active' : ''}`);
      const head = node('div', 'source-card-head');
      const title = node('div', 'source-card-title');
      title.append(node('strong', '', source.name || '未命名曲库'));
      if (active) title.append(node('span', 'source-badge', '当前曲库'));
      const details = source.protocol === 'local' ? '服务器挂载的本机音乐目录' : `${String(source.protocol || '').toUpperCase()} · ${source.host || ''}${source.port ? ':' + source.port : ''} · ${source.share ? source.share + '/' : ''}${source.path || '/'}`;
      const description = node('p', 'source-address', details);
      head.append(title, node('span', `source-state ${source.status === 'error' ? 'error' : ''}`, (source.readingMode==='on-demand'&&source.status==='syncing'?'正在读取索引':statuses[source.status]) || '可用'));
      card.append(head, description);
      if (Number.isFinite(source.count)) card.append(node('p', 'source-note', `${source.count} 首歌曲${source.status === 'syncing' && Number.isFinite(source.downloaded) ? (source.readingMode==='on-demand'?' · 已索引 ':' · 已下载 ') + source.downloaded + (source.readingMode==='on-demand'?' 首':' 个文件') : ''}`));
      if (source.protocol !== 'local') card.append(node('p','source-note',`${source.readingMode==='on-demand'?'按需直读 · 不下载整库':'本地缓存'} · ${(Number(source.cacheBytes||0)/1024/1024).toFixed(1)} MiB · 自动同步 ${source.syncInterval ? source.syncInterval+' 分钟' : '关闭'}${source.rememberCredentials?' · 已记住凭据':''}`));
      if (source.error) card.append(node('p', 'source-error', source.error));
      const actions = node('div', 'source-card-actions');
      function action(label, verb, disabled = false) {
        const item = node('button', 'soft-button', label);
        item.type = 'button'; item.disabled = busy || disabled;
        item.addEventListener('click', () => perform(source.id, verb));
        actions.append(item);
      }
      action(active ? '正在使用' : '切换到此曲库', 'activate', active || (source.status === 'syncing' && source.readingMode!=='on-demand'));
      if (source.protocol !== 'local') {
        const running=['syncing','paused','cancelling'].includes(source.status);
        action('测试连接', 'test', running);
        if(source.status==='syncing')action('暂停同步','pause');
        if(source.status==='paused')action('继续同步','resume');
        if(running)action('取消同步','cancel',source.status==='cancelling');
        const edit=node('button','soft-button','编辑连接');edit.type='button';edit.disabled=running;edit.onclick=()=>{form.dataset.editId=source.id;for(const name of ['name','protocol','port','host','share','path','syncInterval','readingMode'])if(form.elements[name])form.elements[name].value=source[name]??'';form.elements.rememberCredentials.checked=source.rememberCredentials===true;$('#source-share-field').hidden=source.protocol!=='smb';form.elements.share.required=source.protocol==='smb';$('#source-add-submit').textContent='保存连接';form.closest('details').open=true;form.scrollIntoView({behavior:'smooth',block:'nearest'});};actions.append(edit);
        const clear=node('button','source-remove','清理缓存');clear.type='button';clear.disabled=running;clear.onclick=()=>{if(clear.dataset.confirm!=='yes'){clear.dataset.confirm='yes';clear.textContent='确认清理本地缓存';return;}void perform(source.id,'clear-cache');};actions.append(clear);
        card.append(node('p','source-note','移除只删除连接，保留本地缓存。释放空间请先清理缓存，再移除；不会删除远端音乐。'));

        action(source.status === 'syncing' ? '处理中…' : source.readingMode==='on-demand'?'更新远程索引':'重新同步', 'sync', ['syncing','paused','cancelling'].includes(source.status));
        if(source.readingMode==='on-demand'){
          action('重新更新全部信息', 'reindex', running);
          card.append(node('p','source-note','重新更新会逐首读取远程标签、时长、封面和歌词，替换旧索引信息；文件未变化也会重读。'));
        }
        const remove = node('button', 'source-remove', '移除');
        remove.type = 'button'; remove.disabled = busy || ['syncing','paused','cancelling'].includes(source.status);
        remove.addEventListener('click', () => {
          if (remove.dataset.confirm !== 'yes') {
            remove.dataset.confirm = 'yes'; remove.textContent = '确认移除';
            const cancel = node('button', 'source-remove', '取消'); cancel.type = 'button';
            cancel.addEventListener('click', () => renderSources());
            actions.append(cancel); return;
          }
          void perform(source.id, 'delete');
        });
        actions.append(remove);
      }
      card.append(actions);
      if (source.status === 'needs_credentials' || source.status === 'error') {
        const reconnect = node('form', 'source-reconnect');
        const username = document.createElement('input'); username.name = 'username'; username.placeholder = '用户名'; username.autocomplete = 'off'; username.value = source.username || ''; username.setAttribute('aria-label', '重新连接用户名');
        const password = document.createElement('input'); password.type = 'password'; password.name = 'password'; password.placeholder = '重新输入密码'; password.autocomplete = 'new-password'; password.setAttribute('aria-label', '重新连接密码');
        const submit = node('button', 'soft-button', '重新连接'); submit.type = 'submit'; submit.disabled = busy;
        reconnect.append(username, password, submit);
        reconnect.addEventListener('submit', async event => {
          event.preventDefault(); if (busy) return; setBusy(true); feedback('正在重新连接…');
          try {
            await request(`/${encodeURIComponent(source.id)}/connect`, { method: 'POST', body: JSON.stringify({ username: username.value, password: password.value }) });
            password.value = ''; feedback('已重新连接，正在同步曲库。'); await refresh(false);
          } catch (error) { feedback(error.message, true); }
          finally { setBusy(false); renderSources(); }
        });
        card.append(reconnect);
      }
      list.append(card);
    }
    const activeSource = items.find(source => source.active || source.id === snapshot.active);
    button.title = activeSource ? `当前曲库：${activeSource.name}` : '管理与切换曲库';
  }
  function schedule() {
    clearTimeout(timer);
    if (dialog.open || rebuilding.size) timer = setTimeout(() => { void refresh(false); }, 2500);
  }
  async function refresh(showError = true) {
    try {
      snapshot = await request('');
      for(const id of rebuilding){
        const source=snapshot.sources?.find(item=>item.id===id);
        if(source&&!['syncing','paused','cancelling'].includes(source.status)){
          rebuilding.delete(id);
          if(source.status==='ready'){if(window.NightwaveDeviceSource.get()===id)await window.Nightwave?.refresh();feedback('远程歌曲信息已全部重新读取，索引已更新。');}
          else feedback(source.error||'重新更新已停止。',true);
        }
      }
      if (!document.activeElement?.closest('.source-reconnect')) renderSources();
    } catch (error) {
      if (showError) feedback(error.message, true);
    } finally { schedule(); }
  }
  async function perform(id, verb) {
    if (busy) return;
    const removedActive = verb === 'delete' && window.NightwaveDeviceSource.get() === id;
    setBusy(true); feedback('');
    try {
      if(verb==='activate'){window.NightwaveDeviceSource.set(id);}else await request(`/${encodeURIComponent(id)}${verb === 'delete' ? '' : '/' + verb}`, { method: verb === 'delete' ? 'DELETE' : 'POST', body: verb === 'delete' ? undefined : JSON.stringify(verb==='clear-cache'?{confirm:true}:{}) });
      if(verb==='reindex')rebuilding.add(id);
      if(removedActive)window.NightwaveDeviceSource.set('local');
      if (verb === 'activate' || removedActive) {
        const audio = $('#audio');
        if (audio) audio.pause();
        location.hash = '#home';
        await window.Nightwave?.refresh();
        feedback('已切换曲库。');
      } else feedback(verb === 'reindex' ? '正在逐首重新读取全部歌曲信息，可暂停或取消。' : verb === 'sync' ? '已开始同步，完成后可以切换到此曲库。' : verb === 'test' ? '连接测试成功。' : ({pause:'同步已暂停。',resume:'同步已继续。',cancel:'正在取消同步。', 'clear-cache':'本地缓存已清理，远端文件不受影响。'})[verb]||'已移除该曲库连接。');
      await refresh(false);
    } catch (error) { feedback(error.message, true); }
    finally { setBusy(false); renderSources(); }
  }
  form.elements.protocol.addEventListener('change', () => {
    const protocol = form.elements.protocol.value;
    form.elements.port.value = { sftp: 22, ftp: 21, smb: 445 }[protocol];
    const smb = protocol === 'smb';
    $('#source-share-field').hidden = !smb;
    form.elements.share.required = smb;
    $('#source-path-label').textContent = smb ? '共享内的音乐文件夹' : '音乐文件夹路径';
    $('#source-protocol-note').textContent = {
      sftp: '设备需要开启 SFTP 服务。路径填写远程账号可读取的音乐目录。',
      ftp: '设备需要开启 FTP 服务，使用被动模式连接。匿名访问可填 anonymous 用户名。',
      smb: '共享名称填写共享文件夹名，路径填写该共享下的子目录。域账号可填写 DOMAIN\\username。'
    }[protocol];
  });
  const browseButton=node('button','soft-button','浏览目录');browseButton.type='button';
  form.elements.path.parentElement.append(browseButton);
  browseButton.addEventListener('click',()=>{
    const picker=document.createElement('dialog');picker.className='listening-dialog source-directory-picker';picker.setAttribute('aria-label','选择远程音乐目录');
    const heading=node('h2','','选择音乐目录'),locationLabel=node('p','source-address',''),status=node('p','source-note',''),list=node('div','directory-list');
    const controls=node('div','source-card-actions');const up=node('button','soft-button','上一级'),choose=node('button','soft-button','选择此目录'),cancel=node('button','soft-button','取消');for(const item of [up,choose,cancel])item.type='button';controls.append(up,choose,cancel);picker.append(heading,locationLabel,status,list,controls);document.body.append(picker);
    let current=form.elements.path.value||'/',loading=false,revision=0;
    const close=()=>window.NightwaveMotion.close(picker);picker.addEventListener('close',()=>{revision++;picker.remove();browseButton.focus();});cancel.onclick=close;
    choose.onclick=()=>{form.elements.path.value=current;void close();};
    up.onclick=()=>{const parts=current.replace(/\\/g,'/').split('/').filter(Boolean);parts.pop();void load('/'+parts.join('/'));};
    async function load(path){
      if(loading)return;const token=++revision;loading=true;up.disabled=choose.disabled=true;status.textContent='正在读取远程目录…';list.replaceChildren();
      const payload=Object.fromEntries(new FormData(form));payload.path=path;payload.port=Number(payload.port);payload.syncInterval=Number(payload.syncInterval||0);payload.rememberCredentials=false;
      if(form.dataset.editId){payload.sourceId=form.dataset.editId;if(!payload.password){delete payload.password;delete payload.username;}}
      try{const result=await request('/browse',{method:'POST',body:JSON.stringify(payload)});if(token!==revision)return;current=result.path||path;locationLabel.textContent=current;status.textContent=result.truncated?'目录较多，仅显示前 2000 个。':result.directories.length?'点击文件夹进入，或选择当前目录。':'当前目录没有可进入的子文件夹，可以直接选择。';for(const name of result.directories){const item=node('button','directory-item',name);item.type='button';item.onclick=()=>void load(current.replace(/\/$/,'')+'/'+name);list.append(item);}choose.disabled=false;up.disabled=current==='/';}
      catch(error){if(token===revision){status.textContent=error.message;status.classList.add('error');}}
      finally{payload.password='';loading=false;}
    }
    window.NightwaveMotion.open(picker);void load(current);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault(); if (busy) return;
    setBusy(true); feedback('正在添加并连接远程设备…');
    const payload = Object.fromEntries(new FormData(form));
    payload.port = Number(payload.port);
    payload.syncInterval = Number(payload.syncInterval||0);
    payload.rememberCredentials = form.elements.rememberCredentials.checked;
    if (payload.protocol !== 'smb') delete payload.share;
    try {
      const editing=form.dataset.editId;
      if(editing&&!payload.password){delete payload.password;delete payload.username;}
      await request(editing?`/${editing}/edit`:'', { method: 'POST', body: JSON.stringify(payload) });
      delete form.dataset.editId;$('#source-add-submit').textContent='添加并同步';
      form.elements.password.value = '';
      feedback(payload.readingMode==='on-demand'?'远程曲库已添加，正在建立索引；歌曲会逐步出现。':'已保存连接，本地缓存模式需要同步完成后播放。');
      await refresh(false);
    } catch (error) { feedback(error.message, true); }
    finally { payload.password = ''; setBusy(false); renderSources(); }
  });
  button.addEventListener('click', () => {
    openFocus = document.activeElement;
    window.NightwaveMotion.open(dialog); feedback('');
    $('#source-list').replaceChildren(node('p', 'source-note', '正在读取曲库来源…'));
    void refresh();
  });
  dialog.querySelector('[data-source-close]').addEventListener('click', () => window.NightwaveMotion.close(dialog));
  dialog.addEventListener('close', () => { clearTimeout(timer); if(rebuilding.size)schedule(); form.elements.password.value = ''; openFocus?.focus(); });
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) window.NightwaveMotion.close(dialog);
  });
})();

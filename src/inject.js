// Весь скрипт запускается только после того, как SoundCloud загрузился сам.
(function () {
  if (window.top !== window || !['soundcloud.com', 'www.soundcloud.com'].includes(location.hostname)) return;
  if (/^\/(signin|login|signup|connect)/.test(location.pathname)) return;
  let seen = 0;
  (function waitSite() {
    if (document.querySelector('.header, header')) seen++;
    if (seen >= 4) start(); else setTimeout(waitSite, 150);
  })();
  function start() {
if (window.top === window && location.hostname.endsWith('soundcloud.com')) {
  const click = { play: '.playControls__play', next: '.skipControl__next', prev: '.skipControl__previous',
    like: '.playbackSoundBadge__like', shuffle: '.shuffleControl', repeat: '.repeatControl', mute: '.volume__button' };
  const names = { play: 'Пауза / играть', next: 'Следующий', prev: 'Предыдущий', like: 'Лайк', volUp: 'Громче',
    volDown: 'Тише', shuffle: 'Перемешать', repeat: 'Повтор', mute: 'Без звука', settings: 'Настройки' };
  let state, url, sent, ui;
  const send = (cmd, c) => {
    if (document.readyState !== 'complete') return addEventListener('load', () => send(cmd, c), { once: true });
    location.href = 'https://scdesk.act/?do=' + cmd + (c ? '&c=' + encodeURIComponent(JSON.stringify(c)) : '');
  };
  const nice = k => (k || '').replace('Control', 'Ctrl').replace(/Key|Digit|Arrow/, '');
  const node = (tag, id) => { document.getElementById(id)?.remove(); const n = document.createElement(tag); n.id = id; return n; };

  // ---------- волна ----------
  const store = (k, v) => v === undefined ? JSON.parse(localStorage.getItem(k) || '[]') : localStorage.setItem(k, JSON.stringify(v));
  function toast(text) {
    const t = node('div', 'scd-toast'); t.textContent = text; document.body.append(t);
    setTimeout(() => { t.style.transition = 'opacity .4s'; t.style.opacity = 0; setTimeout(() => t.remove(), 400); }, 3600);
  }
  const wait = (find, done, fail, n = 40) => { const r = find(); if (r) done(r); else if (n) setTimeout(() => wait(find, done, fail, n - 1), 400); else fail(); };
  const stop = text => { sessionStorage.removeItem('scdWave'); toast(text); };
  // очередь из рекомендаций по многим лайкам; страница не перезагружается
  let queue = [], current = null, waveTimer, filling;
  async function api(path) {
    const hit = performance.getEntriesByType('resource').map(e => e.name).find(n => n.includes('api-v2.soundcloud.com') && n.includes('client_id='));
    const id = hit && new URL(hit).searchParams.get('client_id');
    const token = document.cookie.match(/(?:^|; )oauth_token=([^;]+)/)?.[1];
    if (!id || !token) throw new Error('нет доступа');
    const r = await fetch(`https://api-v2.soundcloud.com${path}${path.includes('?') ? '&' : '?'}client_id=${id}`,
      { headers: { Authorization: 'OAuth ' + decodeURIComponent(token) } });
    if (!r.ok) throw new Error(r.status);
    return r.json();
  }
  const shuffle = a => a.map(x => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map(p => p[1]);
  // память вкуса: дослушанное поднимает исполнителя, пропущенное опускает
  const scores = () => JSON.parse(localStorage.getItem('scdScore') || '{}');
  function rate(t, delta) {
    const s = scores(); s[t.user_id] = Math.max(-4, Math.min(4, (s[t.user_id] || 0) + delta));
    localStorage.setItem('scdScore', JSON.stringify(s));
    if (delta > 0) store('scdGood', [...store('scdGood'), t.id].slice(-30));
  }
  const mode = () => localStorage.getItem('scdMode') || 'mix';
  async function fill() {
    const me = await api('/me');
    const likes = (await api(`/users/${me.id}/track_likes?limit=200`)).collection.map(l => l.track).filter(Boolean);
    // свежие лайки, случайные старые и то, что недавно дослушано в волне
    const seeds = [...new Set([...shuffle(likes.slice(0, 30)).slice(0, 5), ...shuffle(likes).slice(0, 6)].map(t => t.id)
      .concat(shuffle(store('scdGood')).slice(0, 3)))];
    const lists = await Promise.all(seeds.map(id => api(`/tracks/${id}/related?limit=30`).then(r => r.collection).catch(() => [])));
    const skip = new Set([...likes.map(t => t.id), ...store('scdHeard')]), bad = store('scdBad'), s = scores();
    const found = new Map();
    for (const t of lists.flat()) {
      if (skip.has(t.id) || bad.includes(t.user_id) || s[t.user_id] <= -3 || t.policy === 'SNIP' || t.policy === 'BLOCK') continue;
      const c = found.get(t.id) || { t, hits: 0 }; c.hits++; found.set(t.id, c);
    }
    // выше те, что похожи сразу на несколько твоих треков
    const rank = c => c.hits * 2 + (s[c.t.user_id] || 0) + Math.random() * 3 + (mode() === 'new' && c.t.playback_count < 100000 ? 4 : 0);
    const artists = new Set(queue.map(t => t.user_id));
    const batch = [...found.values()].map(c => [rank(c), c.t]).sort((x, y) => y[0] - x[0]).map(x => x[1])
      .filter(t => !artists.has(t.user_id) && artists.add(t.user_id)).slice(0, 15);
    if (mode() === 'fav') shuffle(likes).slice(0, 4).forEach((t, i) => batch.splice(i * 4 + 2, 0, t));
    queue.push(...batch);
    if (!queue.length) throw new Error('пусто');
  }
  // переход внутри сайта без перезагрузки: роутер SoundCloud слушает popstate
  function go(path) {
    history.pushState({}, '', path);
    dispatchEvent(new PopStateEvent('popstate'));
  }
  const playingPath = () => {
    const a = document.querySelector('.playbackSoundBadge__titleLink');
    return a?.getAttribute('href') ? new URL(a.getAttribute('href'), location.origin).pathname : '';
  };
  let fails = 0;
  function playNext() {
    current = queue.shift();
    if (!current) return stopWave();
    store('scdHeard', [...store('scdHeard'), current.id].slice(-500));
    const mine = current, path = mine.path = new URL(mine.permalink_url).pathname;
    // после трёх неудач подряд волна останавливается, а не листает страницы без конца
    const failed = () => {
      if (current !== mine) return;
      if (++fails < 3) return playNext();
      fails = 0; stopWave(); toast('Волна не смогла включить трек и остановилась');
    };
    go(path);
    wait(() => document.querySelector('.fullHero .sc-button-play, .fullHero__title .sc-button-play, .soundTitle__playButton .sc-button-play'),
      btn => {
        if (current !== mine) return;
        if (!btn.classList.contains('sc-button-pause')) btn.click();
        // трек засчитан, только когда он правда появился в плеере
        wait(() => playingPath() === path, () => { if (current === mine) { mine.started = Date.now(); fails = 0; } }, failed, 20);
      }, failed, 20);
    if (queue.length < 5 && !filling) filling = fill().catch(() => {}).finally(() => filling = null);
  }
  function advance() {
    if (current?.started) rate(current, Date.now() - current.started < 30000 ? -1 : 1);
    playNext();
  }
  // пользователь сам включил другой трек: волна уступает
  document.addEventListener('click', e => {
    if (!e.isTrusted || !current) return;
    if (e.target.closest('.sc-button-play, .playableTile__playButton, .compactTrackList__item') && !e.target.closest('.playControls, #scd-bar, #scd-now')) stopWave();
  }, true);
  function stopWave() {
    clearInterval(waveTimer); queue = []; current = null;
    document.getElementById('scd-dislike')?.remove(); label();
  }
  async function wave() {
    if (waveTimer && current) { stopWave(); if (playBtn()?.classList.contains('playing')) playBtn().click(); return toast('Волна остановлена'); }
    toast('Собираю волну по твоим лайкам…');
    try { await fill(); } catch { return toast('Волна не собралась: войди в аккаунт, открой пару страниц и попробуй ещё раз'); }
    playNext();
    clearInterval(waveTimer);
    // трек кончился или его переключили: сайт ставит свой, а мы — следующий из волны
    waveTimer = setInterval(() => {
      const now = playingPath();
      if (current?.started && Date.now() - current.started > 4000 && now && now !== current.path) advance();
    }, 700);
    const bad = document.createElement('button');
    bad.id = 'scd-dislike'; bad.textContent = '✕ Не то'; bad.title = 'Больше не ставить этого исполнителя';
    bad.onclick = () => { if (current) store('scdBad', [...store('scdBad'), current.user_id].slice(-300)); queue = queue.filter(t => t.user_id !== current?.user_id); playNext(); };
    document.getElementById('scd-bar')?.prepend(bad);
    label();
  }
  const playBtn = () => document.querySelector('.playControls__play');

  // ---------- русский язык ----------
  const ru = { Home: 'Главная', Feed: 'Лента', Library: 'Библиотека', Likes: 'Лайки', Playlists: 'Плейлисты', Albums: 'Альбомы',
    Stations: 'Станции', Following: 'Подписки', History: 'История', Overview: 'Обзор', Search: 'Поиск', Upload: 'Загрузить',
    Follow: 'Подписаться', Share: 'Поделиться', Repost: 'Репост', Like: 'Лайк', Tracks: 'Треки', People: 'Люди', Everything: 'Всё',
    'Next up': 'Далее', 'Recently Played': 'Недавно слушали', 'More of what you like': 'Ещё в твоём вкусе', 'Sign in': 'Войти', Messages: 'Сообщения', Notifications: 'Уведомления', Settings: 'Настройки', Profile: 'Профиль',
    'Try Artist Pro': 'Тариф для артистов', 'Go to playlist': 'К плейлисту', 'View all': 'Все', 'Artists you should follow': 'На кого подписаться',
    'Artist Studio': 'Студия', 'Mixed for you': 'Подборки для тебя', 'For Artists': 'Артистам', Play: 'Играть', Pause: 'Пауза', Comment: 'Комментарий', 'Copy Link': 'Копировать ссылку',
    More: 'Ещё', Liked: 'В лайках', 'Add to Next up': 'Играть следующим', 'Add to Playlist': 'В плейлист', Station: 'Станция', 'Start station': 'Запустить станцию',
    'Add to playlist': 'В плейлист', Followers: 'Подписчики', 'Who to follow': 'Кого читать', 'Refresh list': 'Обновить', 'View all': 'Все',
    'Listening history': 'История', 'Hear the latest posts from the people you’re following:': 'Новое от тех, на кого ты подписан:',
    'Recently played': 'Недавно слушали', 'Related tracks': 'Похожие треки', Recommended: 'Рекомендации', Filter: 'Фильтр', 'Clear': 'Очистить',
    'Following ': 'Подписки', Posted: 'Опубликовал', Verified: 'Проверен', 'Go to mobile app': 'Мобильное приложение', Queue: 'Очередь', 'Create account': 'Регистрация' };
  "Explore=Обзор|Charts=Чарты|New releases=Новинки|Trending=В тренде|Playlist=Плейлист|Album=Альбом|Track=Трек|Artist=Исполнитель|Artists=Исполнители|Genre=Жанр|Public=Открытый|Private=Закрытый|Save=Сохранить|Cancel=Отмена|Delete=Удалить|Edit=Изменить|Close=Закрыть|Next=Далее|Previous=Назад|Back=Назад|Submit=Отправить|Send=Отправить|Done=Готово|Apply=Применить|Download=Скачать|Report=Пожаловаться|Block=Заблокировать|Unfollow=Отписаться|Unlike=Убрать лайк|Reposted=Репостнуто|Reposts=Репосты|Comments=Комментарии|Description=Описание|Show more=Показать ещё|Show less=Свернуть|Sign out=Выйти|Log in=Войти|About=О сервисе|Legal=Правовая информация|Privacy=Конфиденциальность|Cookie Policy=Политика cookie|Cookie Manager=Настройки cookie|Imprint=Реквизиты|Blog=Блог|Jobs=Вакансии|Developers=Разработчикам|Help=Помощь|Keyboard shortcuts=Горячие клавиши|Subscription=Подписка|Language=Язык|Mobile apps=Мобильные приложения|Added=Добавлено|Recently Added=Недавно добавленные|Title=Название|Duration=Длительность|Shuffle=Перемешать|Repeat=Повтор|Volume=Громкость|Mute toggle=Без звука|Play current=Играть|Pause current=Пауза|Skip to next=Следующий|Skip to previous=Предыдущий|Write a comment=Написать комментарий|Clear queue=Очистить очередь|Autoplay station=Автостанция|Hear the tracks you’ve liked:=Треки, которые тебе понравились:|Hear your own playlists and the playlists you’ve liked:=Твои и понравившиеся плейлисты:|Hear who you're following=Твои подписки|Recently played:=Недавно слушали:|Mixed for=Подборки для|Made for you=Для тебя|Discover with Stations=Открывай со станциями|Artists you should follow=На кого подписаться|Artist tools=Инструменты артиста|Amplify=Продвижение|Replace=Замена|Distribute=Дистрибуция|Master=Мастеринг|Artist Studio=Студия|Go to playlist=К плейлисту|Popular tracks=Популярные треки|All=Все|Spotlight=Избранное|Top=Топ|Sort by=Сортировка|Added any time=За всё время|Any length=Любая длина|Top Result=Лучшее совпадение|Buy=Купить|Free download=Скачать бесплатно|Message=Написать|Your insights=Статистика|Start Station=Запустить станцию|Stop=Стоп|Loading=Загрузка|Retry=Повторить".split('|').forEach(p => { const [k, v] = p.split('='); ru[k] = v; });
  const low = Object.fromEntries(Object.entries(ru).map(([k, v]) => [k.toLowerCase(), v]));
  const extra = 'Show more tracks=Показать ещё треки|Insights=Статистика|Your Insights=Твоя статистика|Who to follow=На кого подписаться|Refresh=Обновить|Reposted by=Репостнул|Liked by=Лайкнули|Added to Next up=Добавлено в очередь|Link copied=Ссылка скопирована|Link has been copied to the clipboard!=Ссылка скопирована|Copy=Копировать|Embed=Встроить|Email this=Отправить письмом|Make public=Сделать открытым|Start typing=Начни печатать|No results=Ничего не найдено|Load more=Загрузить ещё|Followed=Ты подписан|Sign in or create an account=Войди или зарегистрируйся|Pro=Про|Go Pro=Оформить Pro|Try Go+=Попробовать Go+|Settings and Privacy=Настройки и приватность|Notifications settings=Настройки уведомлений|New messages=Новые сообщения|View all notifications=Все уведомления|You have no new notifications=Новых уведомлений нет|Your likes=Твои лайки|Your playlists=Твои плейлисты|Following=Подписки|Follow=Подписаться|Follow all=Подписаться на всех|Likes=Лайки|Like=Лайк|Fans=Фанаты|Top fans=Топ фанатов|First fans=Первые фанаты|In playlists=В плейлистах|In albums=В альбомах|Full playlist=Весь плейлист|View=Открыть|Remove=Убрать|Add=Добавить|Create playlist=Создать плейлист|Your playlist=Твой плейлист|Edit your Profile=Изменить профиль|Stats=Статистика|Bio=О себе|Links=Ссылки|Popular=Популярное|Recent=Недавнее|Featured=Избранное|New=Новое|Continue=Продолжить|Accept=Принять|Accept All=Принять все|Reject All=Отклонить все|Got it=Понятно|Learn more=Подробнее|Upgrade now=Улучшить тариф|Get Go+=Оформить Go+|Preview=Фрагмент|Show all=Показать все|Hide=Скрыть|Sign up=Регистрация|Email=Почта|Password=Пароль|Forgot your password?=Забыли пароль?';
  extra.split('|').forEach(p => { const [k, v] = p.split('='); low[k.toLowerCase()] = v; });
  const rules = [[/^Mixed for (.+)$/i, 'Подборки для $1'], [/^Related to (.+)$/i, 'Похоже на $1'], [/^View all (.+)$/i, 'Все: $1'], [/^([\d.,KM]+) comments?$/i, '$1 комментариев'], [/^([\d.,KM]+) reposts?$/i, '$1 репостов'], [/^([\d.,KM]+) likes?$/i, '$1 лайков'], [/^([\d.,KM]+) followers?$/i, '$1 подписчиков'], [/^([\d.,KM]+) tracks?$/i, '$1 треков'],
    [/^(\d+) (second|minute)s? ago$/i, (m, n, u) => `${n} ${u === 'second' ? 'сек' : 'мин'} назад`], [/^(\d+) hours? ago$/i, '$1 ч назад'],
    [/^(\d+) days? ago$/i, '$1 дн назад'], [/^(\d+) months? ago$/i, '$1 мес назад'], [/^(\d+) years? ago$/i, '$1 г назад'],
    [/^Search for /i, 'Поиск: '], [/^More of what you /i, 'Ещё в твоём вкусе']];
  function word(text) {
    const k = text.trim();
    if (!k) return;
    if (low[k.toLowerCase()]) return low[k.toLowerCase()];
    for (const [r, v] of rules) if (r.test(k)) return k.replace(r, v);
  }
  function translate(root) {
    if (state.ru === false) return;
    const skip = '.soundTitle, .playbackSoundBadge, .commentItem, .trackItem, .userBadge, .playableTile__description';
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      const t = word(n.nodeValue);
      if (t && (n.parentElement.closest('button') || !n.parentElement.closest(skip))) n.nodeValue = t;
    }
    for (const e of [root, ...root.querySelectorAll('[placeholder], [title], [aria-label]')])
      for (const a of ['placeholder', 'title', 'aria-label']) {
        const t = !e.closest(skip) && word(e.getAttribute(a) || '');
        if (t) e.setAttribute(a, t);
      }
  }

  // ---------- как в Spotify ----------
  let sleep;
  function sleepTimer(min) {
    clearTimeout(sleep);
    if (min) sleep = setTimeout(() => { const p = document.querySelector('.playControls__play.playing'); p?.click(); }, min * 60000);
    toast(min ? `Пауза через ${min} мин` : 'Таймер выключен');
  }
  let small = false;
  function closeNow() {
    const v = document.getElementById('scd-now');
    if (v) { v.id = 'scd-now-out'; v.style.cssText = 'position:fixed;inset:0;z-index:99998;opacity:0;transition:opacity .25s;pointer-events:none;overflow:hidden'; setTimeout(() => v.remove(), 260); }
    if (small) { small = false; send('mini-off'); }
  }
  function miniPlayer() { if (!document.getElementById('scd-now')) nowPlaying(); small = true; send('mini-on'); }
  addEventListener('keydown', e => { if (e.key === 'Escape') closeNow(); });
  function nowPlaying() {
    if (document.getElementById('scd-now')) return closeNow();
    const v = node('div', 'scd-now'), img = document.createElement('div'), title = document.createElement('h1'), by = document.createElement('p');
    v.onclick = e => { if (e.target === v) closeNow(); };
    const row = document.createElement('nav');
    for (const [text, tip, act] of [['⏮', 'Назад', 'prev'], ['⏯', 'Пауза', 'play'], ['⏭', 'Дальше', 'next'], ['♥', 'Лайк', 'like'], ['✕', 'Закрыть', '']]) {
      const b = document.createElement('button'); b.textContent = text; b.title = tip;
      b.onclick = () => act ? window.scdesk.run(act) : closeNow();
      row.append(b);
    }
    v.append(img, title, by, row);
    document.body.append(v);
    (function update() {
      if (!v.isConnected) return;
      const art = document.querySelector('.playbackSoundBadge span.sc-artwork')?.style.backgroundImage || '';
      img.style.backgroundImage = art.replace(/-t\d+x\d+/, '-t500x500');
      title.textContent = document.querySelector('.playbackSoundBadge__titleLink')?.title || 'Ничего не играет';
      by.textContent = document.querySelector('.playbackSoundBadge__lightLink')?.title || '';
      setTimeout(update, 1000);
    })();
  }

  // ---------- заставка ----------
  function hideSplash() {
    sessionStorage.setItem('scdSeen', '1');
    const s = document.getElementById('scd-splash');
    if (s) { s.style.opacity = 0; setTimeout(() => s.remove(), 500); }
  }

  // ---------- цвет темы ----------
  const orange = v => { const m = v.match(/^rgba?\((\d+), (\d+), (\d+)/); return m && +m[1] > 200 && +m[2] > 40 && +m[2] < 140 && +m[3] < 80; };
  let todo = new Set(), busy = false, asleep = false;
  function clearDark(e, s) {
    if (!document.querySelector('#scd-bg, #scd-art') || e.closest('.header, .playControls, #scd-bar, #scd-panel, #scd-now, #scd-toast, #scd-update, .playbackTimeline, .volume, .dropdownMenu, .modal')) return;
    const m = s.backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
    if (m && Math.max(m[1], m[2], m[3]) < 60 && e.offsetWidth > 30 && e.offsetHeight > 20)
      e.style.setProperty('background-color', 'transparent', 'important');
  }
  function paint(deadline) {
    for (const e of todo) {
        todo.delete(e);
        if (!e.isConnected) continue;
        const s = getComputedStyle(e);
        clearDark(e, s);
        for (const p of ['color', 'background-color', 'border-top-color', 'border-bottom-color', 'fill'])
          if (orange(s.getPropertyValue(p))) e.style.setProperty(p, 'var(--scd-a)', 'important');
        if (deadline.timeRemaining() < 2) break;
    }
    busy = false;
    if (todo.size) schedule();
  }
  function schedule() { if (!busy && !asleep) { busy = true; requestIdleCallback(paint, { timeout: 500 }); } }
  function later(n) { translate(n); todo.add(n); n.querySelectorAll('*').forEach(e => todo.add(e)); schedule(); }
  function hueSat(hex) {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    const h = !d ? 0 : 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
    return [h - 20, max ? d / max : 0];
  }

  // ---------- панель настроек ----------
  const save = () => send('save', { binds: state.binds, dim: state.dim, blur: state.blur, accent: state.accent, ru: state.ru, icon: state.icon, art: state.art, discord: state.discord, zoom: state.zoom || 90, bg: '' });
  function close() { const old = ui; ui = null; old.shadowRoot.querySelector('.p').classList.add('out'); setTimeout(() => old.remove(), 220); send('resume'); }
  function open() {
    if (ui) return close();
    if (!state.binds) return toast('Ещё загружаюсь…');
    ui = node('div', 'scd-panel');
    const root = ui.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      div.p{position:fixed;top:0;right:0;bottom:0;width:290px;overflow:auto;padding:14px;box-sizing:border-box;z-index:99999;
        background:#121118f5;color:#f4f2f7;font:12px "Segoe UI",sans-serif}
      h2{font-size:14px;margin:12px 0 6px} summary{cursor:pointer;font-size:14px;font-weight:600;margin:12px 0 6px} label{display:flex;justify-content:space-between;align-items:center;min-height:30px;gap:8px}
      select,option{font:inherit;color:#fff;background:#25232d;border:0;border-radius:7px;padding:5px 8px} input,button{font:inherit;color:inherit;background:#ffffff14;border:0;border-radius:7px;padding:5px 8px}
      input[type=text]{width:140px;text-align:center} input[type=range]{accent-color:var(--scd-a);padding:0}
      button{cursor:pointer;transition:transform .15s,background .15s} button:hover{background:#ffffff2b;transform:translateY(-1px)} .p{animation:in .45s cubic-bezier(.22,1,.36,1)} .out{animation:in .25s ease-in reverse forwards} @keyframes in{from{transform:translateX(100%);opacity:0}} @media(prefers-reduced-motion:reduce){.p,.out{animation-duration:1ms}} input:focus{outline:2px solid var(--scd-a)} .x{float:right}
    </style><div class="p"><button class="x">✕</button><h2>Фон</h2>
      <button id="pick">Фото, GIF, видео</button> <button id="clear">Убрать</button><p id="name"></p><div id="presets" style="display:flex;flex-wrap:wrap;gap:6px"></div>
      <label>Затемнение<input id="dim" type="range" max="95"></label>
      <label>Размытие<input id="blur" type="range" max="30"></label>
      <label>Цвет темы<input id="accent" type="color"></label>
      <label>Цвет значка и заставки<input id="icon" type="color"></label><h2>Моя волна</h2><label>Режим<select id="mode"><option value="mix">Похожее</option><option value="new">Открытия</option><option value="fav">С любимыми</option></select></label><h2>Плеер</h2><label>Запускать с Windows<input id="auto" type="checkbox"></label><label>Масштаб сайта<input id="zoom" type="range" min="70" max="110" step="5"></label><label>Русский язык<input id="ru" type="checkbox"></label>
      <label>Таймер сна<span><button data-m="15">15</button> <button data-m="30">30</button> <button data-m="60">60</button> <button data-m="0">Выкл</button></span></label>
      <label>Фон от обложки трека<input id="art" type="checkbox"></label>
      <label>Discord ID<input id="discord" type="text" inputmode="numeric" placeholder="Application ID"></label>
      <p id="ver"></p><details><summary>Бинды</summary><div id="binds"></div></details></div>`;
    const $ = id => root.getElementById(id);
    for (const t of ['keydown', 'keyup', 'keypress']) ui.addEventListener(t, e => e.stopPropagation());
    root.querySelector('.x').onclick = close;
    $('pick').onclick = () => send('pick');
    $('clear').onclick = () => send('clear');
    $('name').textContent = state.name || 'Фон не выбран';
    ['Ночь', 'Плащи', 'Облака', 'Пламя', 'Поле', 'Гроза', 'Пианино'].forEach((title, i) => {
      const b = document.createElement('button'); b.textContent = title; b.onclick = () => send('preset', i + 1); $('presets').append(b);
    });
    $('zoom').value = state.zoom || 90;
    $('zoom').onchange = e => { state.zoom = +e.target.value; save(); };
    $('auto').checked = state.autostart;
    $('auto').onchange = e => { state.autostart = e.target.checked; send(state.autostart ? 'auto-on' : 'auto-off'); };
    $('mode').value = mode();
    $('mode').onchange = e => { localStorage.setItem('scdMode', e.target.value); queue = []; toast('Режим применится со следующего трека'); if (current) fill().catch(() => {}); };
    $('art').checked = state.art;
    $('art').onchange = e => { state.art = e.target.checked; save(); tick(); apply(); later(document.body); };
    $('discord').value = state.discord || '';
    $('discord').onchange = e => { state.discord = e.target.value.replace(/\D/g, ''); e.target.value = state.discord; lastTrack = ''; save(); };
    $('ver').textContent = 'Сборка ' + state.build;
    $('ru').checked = state.ru;
    $('ru').onchange = e => { state.ru = e.target.checked; save(); setTimeout(() => location.reload(), 300); };
    root.querySelectorAll('[data-m]').forEach(b => b.onclick = () => sleepTimer(+b.dataset.m));
    for (const k of ['dim', 'blur', 'accent', 'icon']) {
      $(k).value = state[k];
      $(k).onchange = e => { state[k] = k === 'accent' || k === 'icon' ? e.target.value : +e.target.value; apply(); cache(); save(); };
    }
    for (const [id, title] of Object.entries(names)) {
      const l = document.createElement('label'), i = document.createElement('input');
      Object.assign(i, { type: 'text', readOnly: true, value: nice(state.binds[id]), placeholder: 'не назначено' });
      i.onfocus = () => send('pause');
      i.onkeydown = e => {
        if (e.code === 'Tab') return;
        e.preventDefault();
        if (/^(Control|Alt|Shift|Meta)/.test(e.code)) return;
        const m = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
        if (e.code !== 'Backspace' && !m.length && !/^F\d+$/.test(e.code)) return;
        state.binds[id] = e.code === 'Backspace' ? '' : [...m, e.code].join('+');
        i.value = nice(state.binds[id]);
        save();
      };
      i.onblur = () => setTimeout(() => send('resume'), 100);
      l.append(title, i);
      $('binds').append(l);
    }
    document.body.append(ui);
  }

  // ---------- оформление ----------
  function apply() {
    const [hue, sat] = hueSat(state.accent);
    document.documentElement.style.setProperty('--scd-a', state.accent);
    const bg = document.getElementById('scd-bg');
    if (bg) bg.style.filter = state.blur ? `blur(${state.blur}px)` : '';
    let shade = document.getElementById('scd-shade');
    if (!bg) shade?.remove();
    else {
      if (!shade) { shade = node('div', 'scd-shade'); document.body.prepend(shade); }
      shade.style.cssText = `position:fixed;inset:0;z-index:-1;pointer-events:none;background:rgba(0,0,0,${state.dim / 100})`;
    }
    let css = `#scd-bar{gap:4px!important;bottom:56px!important;right:10px!important}#scd-bar button{padding:8px 11px!important;font-size:12px!important;gap:5px!important}
      html{scroll-behavior:smooth}@keyframes scd-in{from{opacity:0}}
      ::-webkit-scrollbar{display:none}
      #scd-bar{animation:scd-up .6s cubic-bezier(.22,1,.36,1)}@keyframes scd-up{from{opacity:0;transform:translateY(20px)}}
      #scd-bar button{display:flex;align-items:center;gap:8px;transition:transform .25s cubic-bezier(.22,1,.36,1)}#scd-bar button:hover{transform:translateY(-2px)}
      #scd-toast{position:fixed;left:50%;bottom:120px;transform:translateX(-50%);z-index:99999;background:#16151cf2;color:#fff;padding:12px 20px;border-radius:12px;animation:scd-in .25s}
      #scd-now{position:fixed;inset:0;z-index:99998;background:#0b0a10f2;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;animation:scd-in .3s;cursor:pointer}
      #scd-now div{width:min(55vh,80vw);aspect-ratio:1;background-size:cover;border-radius:16px}#scd-now h1{color:#fff;font-size:28px}
      @keyframes scd-in{from{opacity:0}}
      .waveform__layer canvas,.playbackSoundBadge canvas{filter:hue-rotate(${hue}deg) saturate(${sat})}
      #scd-bar{position:fixed;right:16px;bottom:64px;z-index:9999;display:flex;gap:8px}
      #scd-bar button{border:0;border-radius:22px;padding:11px 18px;background:#111c;color:#fff;cursor:pointer}
      #scd-bar button:first-child{background:var(--scd-a);color:#000;font-weight:600}`;
    if (bg || document.getElementById('scd-art')) css += `html{background:#000!important}
      body,body :is(div,section,main,aside,article,header,footer,nav,ul,ol,li):not([class*=playbackTimeline]):not([class*=volume]):not([class*=dropdown]):not([class*=modal]):not([class*=Menu]){background-color:transparent!important}
      body *{border-color:transparent!important;box-shadow:none!important}
      body .sc-button:not(.sc-button-play),body input,body .headerSearch__submit{background-color:#ffffff14!important;}
      /* реклама для артистов: отдельный тёмный блок */
      .webiEmbeddedModule,.l-sidebar-right iframe,.header__upsellWrapper{display:none!important}
      .header a,.header button,.header__navMenu li a,.header__moreButton{background-color:transparent!important}
      .header,.playControls__inner,.playControls__bg{background:#0006!important}
      [class*=dropdown],[class*=Menu],.modal__modal{background-color:#16151cf2!important}`;
    if (document.querySelector('#scd-bg, #scd-art')) {
      const h = '.header'.repeat(5), p = '.playControls'.repeat(5);
      css += `
      ${h}{background:#0c0b10b3!important}
      ${h} :is(a,li,ul,nav,div,button,span):not([class*=dropdown]):not([class*=Menu__list]){background-color:transparent!important}
      ${h} a.selected{color:var(--scd-a)!important}
      ${p},${p} .playControls__inner,${p} .playControls__bg{background:#0c0b10eb!important}`;
    }
    css += `
      body{-webkit-font-smoothing:antialiased}
      a,button,.sc-button{transition:color .2s,background-color .2s,opacity .2s,transform .2s cubic-bezier(.22,1,.36,1)!important}
      button:active,.sc-button:active{transform:scale(.95)!important}
      .sc-button,input,.headerSearch__input{border-radius:999px!important}
      .image__full,.sc-artwork{border-radius:8px}
      .playableTile__artwork,.audibleTile__artwork{transition:transform .25s cubic-bezier(.22,1,.36,1)}
      .playableTile:hover .playableTile__artwork,.audibleTile:hover .audibleTile__artwork{transform:translateY(-4px)}
      #scd-bar:not([hidden]){display:flex!important}#scd-bar{align-items:center;float:left;height:46px;margin-right:8px;position:static!important}
      #scd-bar.dock{position:fixed!important}
      #scd-bar:not(.dock) button{background:transparent!important;color:#ccc;box-shadow:none!important}
      #scd-bar:not(.dock) button:hover{color:#fff;background:#ffffff1f!important;transform:none}
      #scd-bar:not(.dock) button:first-of-type{color:var(--scd-a)}
      #scd-now div{transition:background-image .5s}#scd-now nav{display:flex;gap:10px}
      @media(prefers-reduced-motion:reduce){*{animation-duration:1ms!important;transition-duration:1ms!important}}
      #scd-now nav button{width:48px;height:48px;border:0;border-radius:50%!important;background:#ffffff1a;color:#fff;font-size:18px;cursor:pointer}
      #scd-now h1{font-size:20px!important;text-align:center;padding:0 16px}
      @media(max-width:420px){#scd-now div{width:78vw}}`;
    const style = node('style', 'scd-style'); style.textContent = css; document.head.append(style);
  }
  const db = run => new Promise(done => {
    try {
      const open = indexedDB.open('scdesk', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('bg');
      open.onsuccess = () => { const r = run(open.result.transaction('bg', 'readwrite').objectStore('bg')); r.onsuccess = () => done(r.result); r.onerror = () => done(); };
      open.onerror = () => done();
    } catch { done(); }
  });
  let asked;
  function show(blob) {
    if (url) URL.revokeObjectURL(url);
    document.getElementById('scd-bg')?.remove();
    if (!blob) return;
    url = URL.createObjectURL(blob);
    const video = blob.type.startsWith('video');
    const bg = node(video ? 'video' : 'img', 'scd-bg');
    if (video) Object.assign(bg, { muted: true, loop: true, autoplay: true, playsInline: true });
    bg.src = url;
    bg.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;object-fit:cover;z-index:-2;pointer-events:none;transform:translateZ(0);animation:scd-in .6s';
    document.body.prepend(bg);
    if (video) bg.play().catch(() => {});
    apply();
    later(document.body);
  }
  const blobOf = x => new Blob([x.bytes], { type: x.mime });
  function background(t) {
    if (t.data) {
      const bytes = Uint8Array.from(atob(t.data), c => c.charCodeAt(0));
      sent = t.key;
      db(s => s.put({ key: t.key, bytes, mime: t.mime }, 'last'));
      return show(blobOf({ bytes, mime: t.mime }));
    }
    if (t.key === sent) return;
    if (!t.key) { sent = ''; db(s => s.delete('last')); return show(); }
    db(s => s.get('last')).then(saved => {
      if (saved?.key === t.key) { if (sent !== t.key) { sent = t.key; show(blobOf(saved)); } }
      else if (asked !== t.key) { asked = t.key; send('need'); }
    });
  }
  function theme(t) {
    if (!document.body) return setTimeout(() => theme(t), 50);
    state = t;
    background(t);
    delete t.data;
    apply();
    if (ui) ui.shadowRoot.getElementById('name').textContent = t.name || 'Фон не выбран';
    cache();
    init();
    translate(document.body);
    later(document.body);
    hideSplash();
  }
  const cache = () => localStorage.setItem('scdState', JSON.stringify({ ...state, data: '' }));
  const svg = d => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">${d}</svg>`;
  function label() {
    const b = document.querySelector('#scd-bar button:not(#scd-dislike)');
    if (b) b.innerHTML = svg('<path d="M3 12v0M7 8v8M12 4v16M17 8v8M21 12v0"/>') + (current ? 'Стоп' : 'Волна');
  }
  let ready;
  const guest = () => !!document.querySelector('.loginButton, .signupButton, .header__loginMenu');
  function mount(bar) {
    bar.hidden = guest();
    bar.style.display = guest() ? 'none' : '';
    const header = document.querySelector('.header__right');
    bar.classList.toggle('dock', !header);
    if (header) header.prepend(bar); else if (bar.parentElement !== document.body) document.body.append(bar);
  }
  function init() {
    if (ready || !document.body) return false;
    ready = true;
    const bar = node('div', 'scd-bar');
    const items = [['', wave, ''], ['Сейчас играет', nowPlaying, '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2"/>'],
      ['Мини-плеер', miniPlayer, '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M13 14h5"/>'], ['Настройки', open, '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>']];
    for (const [text, fn, icon] of items) {
      const b = document.createElement('button'); b.innerHTML = svg(icon); b.title = text; b.onclick = fn; bar.append(b);
    }
    mount(bar);
    setInterval(() => { if (!bar.isConnected || bar.parentElement === document.body || bar.hidden !== guest()) mount(bar); }, 1000);
    label();
    apply();
    later(document.body);
    new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(n => n.nodeType === 1 && later(n))))
      .observe(document.body, { childList: true, subtree: true });
    new MutationObserver(list => list.forEach(m => {
      const n = m.target, t = state.ru !== false && !n.parentElement?.closest('.soundTitle, .playbackSoundBadge, .commentItem, .trackItem') && word(n.nodeValue);
      if (t && t !== n.nodeValue) n.nodeValue = t;
    })).observe(document.body, { characterData: true, subtree: true });
    db(s => s.get('last')).then(saved => { if (saved && !sent && state.key === saved.key) { sent = saved.key; show(blobOf(saved)); } });
    send('ready');
  }
  state = JSON.parse(localStorage.getItem('scdState') || 'null') || { accent: '#ff5500', icon: '#ff5500', dim: 55, blur: 0 };
  init();

  // ---------- обложка на фон и статус ----------
  let lastTrack = '';
  function tick() {
    const art = state.art && document.querySelector('.playbackSoundBadge span.sc-artwork')?.style.backgroundImage;
    let box = document.getElementById('scd-art');
    if (art && document.body) {
      if (!box) {
        box = node('div', 'scd-art'); document.body.prepend(box);
        box.style.cssText = 'position:fixed;inset:-60px;z-index:-1;background-size:cover;background-position:center;filter:blur(40px) brightness(.45);transition:background-image 1s';
        apply(); later(document.body);
      }
      const big = art.replace(/-t\d+x\d+/, '-t500x500');
      if (box.dataset.src !== big) { box.dataset.src = big; box.style.backgroundImage = big; }
    } else if (box && !state.art) { box.remove(); apply(); }
    if (!state.discord) return;
    const playing = document.querySelector('.playControls__play.playing');
    const t = playing ? document.querySelector('.playbackSoundBadge__titleLink')?.title || '' : '';
    const a = playing ? document.querySelector('.playbackSoundBadge__lightLink')?.title || '' : '';
    if (t + a !== lastTrack && !ui) { lastTrack = t + a; send('track', { t, a }); }
  }
  setInterval(tick, 3000);

  function update(n) {
    if (document.getElementById('scd-update') || !document.body) return;
    const b = node('button', 'scd-update');
    b.textContent = `Обновить до сборки ${n}`;
    b.style.cssText = 'position:fixed;right:16px;bottom:120px;z-index:9999;border:0;border-radius:22px;padding:11px 18px;background:var(--scd-a);color:#000;font-weight:600;cursor:pointer';
    b.onclick = () => { b.textContent = 'Скачиваю…'; b.disabled = true; send('update'); };
    document.body.append(b);
  }

  function awake(on) {
    if (asleep === !on) return;
    asleep = !on;
    const v = document.querySelector('video#scd-bg');
    if (v) on ? v.play().catch(() => {}) : v.pause();
    if (on) schedule();
  }
  document.addEventListener('visibilitychange', () => awake(!document.hidden));

  window.scdesk = {
    toast, update, awake,
    theme,
    run(a) {
      if (a === 'settings') return open();
      if (a === 'next' && current) return advance();
      if (click[a]) return document.querySelector(click[a])?.click();
      const keyCode = a === 'volUp' ? 38 : 40;
      document.body.dispatchEvent(new KeyboardEvent('keydown', { keyCode, which: keyCode, shiftKey: true, bubbles: true }));
    }
  };
}

  }
})();

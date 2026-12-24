(function() {
    // UniGet Pro Content Script

    const messages = {
        tr: {
            download: 'İndir',
            checking: 'Kontrol ediliyor',
            starting: 'Başlıyor',
            downloading: 'İniyor',
            done: 'İndi',
            copy_file: 'Dosyayı kopyala',
            copied: 'Kopyalandı, yapıştırabilirsin',
            retry: 'Yeniden dene',
            error: 'İndirilemedi',
            not_media: 'Bu bağlantıda video ya da ses bulunamadı.',
            offline: 'UniGet kapalı. Uygulamayı aç, sonra yeniden dene.',
            options: 'Seçenekler',
            quality: 'Kalite',
            best: 'En iyi',
            audio: 'Yalnızca ses (MP3)',
            start_time: 'Şuradan kes',
            end_time: 'Şuraya kadar',
            playlist: 'Çalma listesinin tamamını indir',
            subs: 'Altyazıları videoya göm',
            quick_mode: 'Bir dahaki sefere sormadan indir'
        },
        en: {
            download: 'Download',
            checking: 'Checking',
            starting: 'Starting',
            downloading: 'Downloading',
            done: 'Downloaded',
            copy_file: 'Copy file',
            copied: 'Copied, ready to paste',
            retry: 'Try again',
            error: 'Download failed',
            not_media: 'No video or audio found at this link.',
            offline: 'UniGet is closed. Open the app, then try again.',
            options: 'Options',
            quality: 'Quality',
            best: 'Best',
            audio: 'Audio only (MP3)',
            start_time: 'Cut from',
            end_time: 'Cut to',
            playlist: 'Download the whole playlist',
            subs: 'Embed subtitles',
            quick_mode: 'Next time, download without asking'
        }
    };

    const userLang = navigator.language.split('-')[0];
    const t = (key) => (messages[userLang] || messages.en)[key];
    // chrome namespace works callback-style in both Chrome and Firefox;
    // Firefox's `browser` namespace rejects callbacks (promise-only API).
    const myBrowser = typeof chrome !== 'undefined' && chrome.runtime ? chrome : browser;
    const API_BASE = 'http://127.0.0.1:3000';

    let currentVideoInfo = null;
    let pollTimer = null;
    let positionRaf = null;
    let positionFallbackTimer = null;
    let cachedVideo = null;
    let cachedVideoAt = 0;
    let lastUrl = '';
    let targetUrl = window.location.href;
    let lastActivity = Date.now();
    let mouseX = 0;
    let mouseY = 0;
    let isMouseOverBtn = false;
    let state = 'idle';
    let downloadId = null;
    let resetTimer = null;

    function bgFetch(url, options = {}) {
        return new Promise((resolve, reject) => {
            myBrowser.runtime.sendMessage({ type: 'fetch', url, options }, response => {
                if (myBrowser.runtime.lastError) reject(myBrowser.runtime.lastError);
                else resolve(response);
            });
        });
    }

    function setVisible(el, show) {
        el.style.display = show ? (el.dataset.display || 'flex') : 'none';
    }

    function safeUrl(value) {
        try { return new URL(value, window.location.href); } catch { return null; }
    }

    // yt-dlp's X/Twitter extractor needs a segment before /status/, i.e.
    // /<user>/status/<id> (or /i/status/<id>). Matching only "/status/<id>"
    // drops the username and yields an "Unsupported URL" error, so preserve
    // the segment that precedes /status/ and fall back to /i/status/<id>.
    function normalizeStatusPath(pathname) {
        let m = pathname.match(/\/([^/]+)\/status\/(\d+)/);
        if (m) return `/${m[1]}/status/${m[2]}`;
        m = pathname.match(/\/status\/(\d+)/);
        if (m) return `/i/status/${m[1]}`;
        return null;
    }

    function getStatusUrlFromElement(el) {
        const article = el?.closest?.('article') || document.elementFromPoint(mouseX, mouseY)?.closest?.('article');
        const scope = article || document;
        const anchors = scope.querySelectorAll ? scope.querySelectorAll('a[href*="/status/"]') : [];
        for (const a of anchors) {
            const parsed = safeUrl(a.getAttribute('href'));
            if (!parsed) continue;
            if (!/(^|\.)x\.com$|(^|\.)twitter\.com$/.test(parsed.hostname)) continue;
            const normalized = normalizeStatusPath(parsed.pathname);
            if (!normalized) continue;
            parsed.pathname = normalized;
            parsed.search = '';
            parsed.hash = '';
            return parsed.toString();
        }

        const current = safeUrl(window.location.href);
        if (current && /(^|\.)x\.com$|(^|\.)twitter\.com$/.test(current.hostname)) {
            const normalized = normalizeStatusPath(current.pathname);
            if (normalized) {
                current.pathname = normalized;
                current.search = '';
                current.hash = '';
                return current.toString();
            }
        }
        return null;
    }

    function getCanonicalMediaUrl(video) {
        const host = window.location.hostname;
        if (host.includes('youtube.com') || host === 'youtu.be') return window.location.href;
        if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')) {
            return getStatusUrlFromElement(video) || window.location.href;
        }
        return window.location.href;
    }

    function getFastInfo(video) {
        const host = (() => {
            try { return new URL(targetUrl).hostname.replace(/^www\./, ''); } catch { return ''; }
        })();
        const article = video?.closest?.('article');
        const articleText = article?.innerText?.split('\n').filter(Boolean).slice(0, 3).join(' - ');
        const title = (articleText || document.title || 'Video / Media').replace(/\s+/g, ' ').trim();
        const metaImage = document.querySelector('meta[property="og:image"]')?.content || '';
        return {
            title,
            thumbnail: video?.poster || metaImage,
            author: host
        };
    }

    function applyInfo(info) {
        currentVideoInfo = info;
        videoTitle.textContent = info.title || 'Video';
        if (state === 'idle') videoSub.textContent = info.author || '';
        // Boş src kırık görsel simgesi çizer; kapak yoksa düz kutu kalır.
        if (info.thumbnail) thumbnail.src = info.thumbnail;
        else thumbnail.removeAttribute('src');
    }

    function hidePopup() {
        setVisible(popup, false);
    }

    function getBestVideo() {
        const now = Date.now();
        if (cachedVideo && cachedVideo.isConnected && now - cachedVideoAt < 700) return cachedVideo;

        let best = null;
        let maxArea = 0;
        if (window.location.hostname.includes('youtube.com')) {
            best = document.querySelector('video.html5-main-video');
            if (best && best.isConnected) {
                cachedVideo = best;
                cachedVideoAt = now;
                return best;
            }
        }

        for (const v of document.querySelectorAll('video')) {
            if (!v.isConnected) continue;
            const r = v.getBoundingClientRect();
            if (r.top >= window.innerHeight - 20 || r.bottom <= 20 ||
                r.left >= window.innerWidth - 20 || r.right <= 20) continue;
            const area = r.width * r.height;
            if (area > maxArea && area > 5000) {
                maxArea = area;
                best = v;
            }
        }
        cachedVideo = best;
        cachedVideoAt = now;
        return best;
    }

    function h(tag, className, props = {}, children = []) {
        const el = Object.assign(document.createElement(tag), props);
        if (className) el.className = className;
        el.append(...children);
        return el;
    }

    // Bazı siteler innerHTML'i engeller (Trusted Types); çizim düğüm düğüm kurulur.
    function icon(...paths) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 20 20');
        svg.setAttribute('class', 'uniget-icon');
        for (const [d, className] of paths) {
            const path = document.createElementNS(ns, 'path');
            path.setAttribute('d', d);
            if (className) path.setAttribute('class', className);
            svg.append(path);
        }
        return svg;
    }
    const ICONS = {
        download: icon(['M10 3v8M6.6 8L10 11.4 13.4 8', 'uniget-arrow'], ['M3.5 13v3.5h13V13']),
        done: icon(['M4.5 10.5l3.8 3.8L15.5 6.5']),
        error: icon(['M10 4.5v6.5M10 15.2v.1'])
    };

    const btnFill = h('span', 'uniget-mini-fill');
    const btn = h('div', 'uniget-mini-btn', { title: 'UniGet' }, [btnFill, ICONS.download]);

    const thumbnail = h('img', 'uniget-thumb', { alt: '' });
    thumbnail.addEventListener('error', () => thumbnail.removeAttribute('src'));
    const videoTitle = h('span', 'uniget-title');
    const videoSub = h('span', 'uniget-sub');
    const rowFill = h('span', 'uniget-fill');
    const row = h('div', 'uniget-row', {}, [rowFill, thumbnail, h('div', '', {}, [videoTitle, videoSub])]);
    const errorText = h('p', 'uniget-error', { hidden: true });
    errorText.setAttribute('role', 'alert');

    const qualitySelect = h('select', '', { ariaLabel: t('quality') }, [
        ['best', t('best')], ['2160', '2160p (4K)'], ['1440', '1440p'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['audio', t('audio')]
    ].map(([value, text]) => h('option', '', { value, textContent: text })));
    const btnStart = h('button', 'uniget-primary', { type: 'button' });

    const check = (key, checked) => {
        const input = h('input', '', { type: 'checkbox', checked });
        return [input, h('label', 'uniget-check', {}, [input, t(key)])];
    };
    const time = (key) => {
        const input = h('input', 'uniget-time', { type: 'text', placeholder: '00:00:00' });
        return [input, h('label', 'uniget-field', {}, [t(key), input])];
    };
    const [startTimeInp, startField] = time('start_time');
    const [endTimeInp, endField] = time('end_time');
    const [plChk, plLabel] = check('playlist', false);
    const [subsChk, subsLabel] = check('subs', localStorage.getItem('uniget_ext_subs') === 'true');
    const [quickChk, quickLabel] = check('quick_mode', localStorage.getItem('uniget_ext_quick') === 'true');
    const options = h('div', 'uniget-options', { hidden: true }, [startField, endField, plLabel, subsLabel, quickLabel]);
    const moreBtn = h('button', 'uniget-more', { type: 'button', textContent: t('options'), ariaExpanded: 'false' });

    const popup = h('div', 'uniget-popup', { role: 'dialog', ariaLabel: 'UniGet' }, [
        row, errorText, h('div', 'uniget-main', {}, [qualitySelect, btnStart]), moreBtn, options
    ]);
    for (const el of [btn, popup]) {
        el.dataset.display = el === btn ? 'flex' : 'block';
        setVisible(el, false);
        document.body.appendChild(el);
    }

    // idle → checking → downloading → done | error. Panel ve düğme aynı durumu gösterir.
    function setState(next, { progress = 0, text = '' } = {}) {
        state = next;
        clearTimeout(resetTimer);
        popup.dataset.state = btn.dataset.state = next;
        const full = next === 'done' ? 1 : next === 'downloading' ? progress / 100 : 0;
        rowFill.style.transform = next === 'checking' ? '' : `scaleX(${full})`;
        btnFill.style.transform = `scaleY(${full})`;
        btn.querySelector('svg').replaceWith(ICONS[next] || ICONS.download);
        btn.title = next === 'error' ? `UniGet: ${text}` : 'UniGet';

        const idle = next === 'idle' || next === 'error';
        errorText.hidden = next !== 'error';
        errorText.textContent = text;
        videoSub.textContent = idle ? (currentVideoInfo?.author || '') : text;
        qualitySelect.hidden = moreBtn.hidden = !idle;
        if (!idle) options.hidden = true;
        else options.hidden = moreBtn.ariaExpanded !== 'true';
        btnStart.disabled = next === 'checking' || next === 'downloading';
        btnStart.textContent = t({ idle: 'download', checking: 'checking', downloading: 'downloading', done: 'copy_file', error: 'retry' }[next]);

        // Panel kapalıyken sonuç düğmede birkaç saniye durur, sonra eski hâline döner.
        if (next === 'done' || next === 'error') {
            resetTimer = setTimeout(() => {
                if (popup.style.display === 'none') setState('idle');
                requestPositionUpdate();
            }, 3000);
        }
        requestPositionUpdate();
    }

    function updatePosition() {
        positionRaf = null;
        const video = getBestVideo();
        if (!video) {
            setVisible(btn, false);
            return;
        }

        const rect = video.getBoundingClientRect();
        const isMouseInside = mouseX >= rect.left && mouseX <= rect.right &&
            mouseY >= rect.top && mouseY <= rect.bottom;
        const shouldShow = (isMouseInside && Date.now() - lastActivity < 2500) ||
            isMouseOverBtn || popup.style.display !== 'none' || state !== 'idle';

        if (shouldShow) {
            btn.style.top = `${Math.round(rect.top + 15)}px`;
            btn.style.left = `${Math.round(rect.left + rect.width / 2 - 19)}px`;
            btn.style.opacity = '1';
            btn.style.pointerEvents = 'auto';
            setVisible(btn, true);
        } else {
            btn.style.opacity = '0';
            btn.style.pointerEvents = 'none';
            setTimeout(() => { if (btn.style.opacity === '0') setVisible(btn, false); }, 200);
        }

        if (window.location.href !== lastUrl) {
            lastUrl = window.location.href;
            plChk.checked = lastUrl.includes('&list=');
        }
    }

    function requestPositionUpdate() {
        if (document.hidden || positionRaf) return;
        positionRaf = requestAnimationFrame(updatePosition);
    }

    function startPositionFallback() {
        clearInterval(positionFallbackTimer);
        positionFallbackTimer = setInterval(requestPositionUpdate, document.hidden ? 5000 : 1800);
    }

    async function isAppOnline() {
        try {
            const result = await bgFetch(`${API_BASE}/api/health`);
            return !!result && !result.error;
        } catch {
            return false;
        }
    }

    async function loadInfo(video) {
        applyInfo(getFastInfo(video));
        const host = (() => {
            try { return new URL(targetUrl).hostname; } catch { return ''; }
        })();
        if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')) return;

        try {
            const data = await bgFetch(`https://noembed.com/embed?url=${encodeURIComponent(targetUrl)}`);
            if (data && data.title) {
                applyInfo({
                    title: data.title,
                    thumbnail: data.thumbnail_url || currentVideoInfo?.thumbnail || '',
                    author: data.author_name || currentVideoInfo?.author || ''
                });
            }
        } catch {}
    }

    async function validateMediaBeforeDownload(url) {
        const result = await bgFetch(`${API_BASE}/api/validate-media`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url }),
            timeout: 25000
        });
        if (!result || result.error) throw new Error(readError(result?.error));
        if (result.downloadable === false || result.mediaType === 'image') throw new Error(t('not_media'));
        return result;
    }

    // Sunucu hatası "HTTP 500: {"error":"..."}" biçiminde gelir; yalnızca cümle gösterilir.
    function readError(message) {
        const text = String(message || '').replace(/^error:/, '');
        const json = text.match(/\{.*\}/s);
        try { return JSON.parse(json[0]).error.slice(0, 200); } catch { return text.slice(0, 200) || t('error'); }
    }

    function openPopup(anchorRect, video = getBestVideo(), forcedUrl = null) {
        const nextUrl = forcedUrl || getCanonicalMediaUrl(video);
        // Süren indirmenin paneli yeniden açılınca ilerleme kaybolmaz.
        const keep = nextUrl === targetUrl && state !== 'idle' && state !== 'error';
        targetUrl = nextUrl;
        if (!keep) {
            clearTimeout(pollTimer);
            setState('idle');
            loadInfo(video);
        }
        setVisible(popup, true);

        const top = anchorRect ? Math.min(window.innerHeight - popup.offsetHeight - 10, Math.round(anchorRect.bottom + 8)) : 20;
        popup.style.top = `${Math.max(10, top)}px`;
        popup.style.left = anchorRect ? `${Math.max(10, Math.min(window.innerWidth - popup.offsetWidth - 10, Math.round(anchorRect.left + anchorRect.width / 2 - popup.offsetWidth / 2)))}px` : 'auto';
        popup.style.right = anchorRect ? 'auto' : '20px';
        btnStart.focus({ preventScroll: true });
        requestPositionUpdate();
    }

    function pollDownload(id, shown = 0) {
        clearTimeout(pollTimer);
        pollTimer = setTimeout(async () => {
            let dl = null;
            try { dl = await bgFetch(`${API_BASE}/api/status/${id}`); } catch {}
            if (id !== downloadId || state !== 'downloading') return;
            if (!dl || dl.error) return setState('error', { text: t('offline') });
            const status = String(dl.status || '');
            if (status === 'completed') return setState('done', { text: t('done') });
            if (status === 'failed' || status.startsWith('error:')) {
                return setState('error', { text: readError(dl.errorDetail || status.replace(/^failed$/, '')) });
            }
            // Görüntü ve ses ayrı iner; ikinci dosyada yüzde geri kaçmasın.
            const progress = Math.max(shown, Math.floor(dl.progress || 0));
            const speed = /\d/.test(dl.speed || '') ? dl.speed.replace('iB/s', 'B/s') : '';
            const percent = (progress / 100).toLocaleString(userLang, { style: 'percent' });
            setState('downloading', { progress, text: progress ? [percent, speed].filter(Boolean).join(', ') : t('starting') });
            pollDownload(id, progress);
        }, 500);
    }

    async function queueDownload() {
        if (state === 'checking' || state === 'downloading') return;
        const url = targetUrl;
        setState('checking', { text: t('checking') });
        try {
            if (!await isAppOnline()) throw new Error(t('offline'));
            await validateMediaBeforeDownload(url);
            const res = await bgFetch(`${API_BASE}/api/download`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    url,
                    title: currentVideoInfo ? currentVideoInfo.title : (document.title || 'Video').replace(' - YouTube', ''),
                    thumbnail: currentVideoInfo?.thumbnail || null,
                    quality: qualitySelect.value,
                    isPlaylist: plChk.checked,
                    autoOpen: false,
                    subtitles: subsChk.checked,
                    startTime: startTimeInp.value.trim() || null,
                    endTime: endTimeInp.value.trim() || null
                })
            });
            if (!res || !res.id) throw new Error(readError(res && res.error));
            // Beklerken başka bir video seçildiyse panel artık onu gösteriyordur.
            if (url !== targetUrl) return;
            downloadId = res.id;
            setState('downloading', { text: t('starting') });
            pollDownload(res.id);
        } catch (e) {
            if (url === targetUrl) setState('error', { text: e.message });
        }
    }

    async function copyFile() {
        btnStart.disabled = true;
        const res = await bgFetch(`${API_BASE}/api/copy-file`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: downloadId })
        }).catch((e) => ({ error: e.message }));
        btnStart.disabled = false;
        videoSub.textContent = res && res.success ? t('copied') : readError(res && res.error);
    }

    document.addEventListener('mousemove', (e) => {
        mouseX = e.clientX;
        mouseY = e.clientY;
        lastActivity = Date.now();
        requestPositionUpdate();
    }, { passive: true });

    btn.addEventListener('mouseenter', () => {
        isMouseOverBtn = true;
        lastActivity = Date.now();
        requestPositionUpdate();
    });
    btn.addEventListener('mouseleave', () => {
        isMouseOverBtn = false;
        requestPositionUpdate();
    });

    btn.onclick = (e) => {
        e.stopPropagation();
        const video = getBestVideo();
        const url = getCanonicalMediaUrl(video);
        if (quickChk.checked && state === 'idle') {
            targetUrl = url;
            applyInfo(getFastInfo(video));
            queueDownload();
            return;
        }
        openPopup(btn.getBoundingClientRect(), video, url);
    };

    btnStart.onclick = () => (state === 'done' ? copyFile() : queueDownload());
    moreBtn.onclick = () => {
        options.hidden = !options.hidden;
        moreBtn.ariaExpanded = String(!options.hidden);
        // Alttaki seçenekler pencerenin dışında kalmasın
        popup.style.top = `${Math.max(10, Math.min(popup.offsetTop, window.innerHeight - popup.offsetHeight - 10))}px`;
    };

    // Sayfanın kısayolları (YouTube'da k, m, f) panelde yazarken çalışmasın.
    popup.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') return;
        e.stopPropagation();
        if (e.key === 'Enter' && e.target.matches('input[type="text"], select')) {
            e.preventDefault();
            queueDownload();
        }
    });

    quickChk.addEventListener('change', () => {
        localStorage.setItem('uniget_ext_quick', String(quickChk.checked));
    });
    subsChk.addEventListener('change', () => {
        localStorage.setItem('uniget_ext_subs', String(subsChk.checked));
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && popup.style.display !== 'none') {
            hidePopup();
        }
    });

    document.addEventListener('click', (e) => {
        if (!popup.contains(e.target) && e.target !== btn && !btn.contains(e.target)) {
            hidePopup();
        }
    }, true);

    window.addEventListener('resize', requestPositionUpdate);
    window.addEventListener('scroll', requestPositionUpdate, { passive: true });
    document.addEventListener('visibilitychange', () => {
        cachedVideo = null;
        startPositionFallback();
        requestPositionUpdate();
    });

    myBrowser.runtime.onMessage.addListener((msg) => {
        if (msg.action === 'trigger_download') {
            const video = getBestVideo();
            openPopup(null, video, msg.url || getCanonicalMediaUrl(video));
        }
    });

    if (window.location.host === 'localhost:3000' || window.location.host === '127.0.0.1:3000') {
        document.body.dataset.unigetExtension = 'active';
        try {
            document.body.dataset.unigetExtensionVersion = myBrowser.runtime.getManifest().version;
        } catch (e) { /* version unavailable */ }
    }

    requestPositionUpdate();
    startPositionFallback();
})();

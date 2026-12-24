// Yaşanmış hataların geri gelmesini engeller. Ağ ve gerçek yt-dlp gerektirmez.
const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const port = 36000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${port}`;
const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'uniget-regression-'));
const dir = path.join(appData, 'dl');
const binDir = path.join(appData, 'uniget', 'bin');
fs.mkdirSync(binDir, { recursive: true });
fs.mkdirSync(dir);

const state = {};
for (let i = 0; i < 3; i++) {
    const filePath = path.join(dir, `v${i}.mp4`);
    fs.writeFileSync(filePath, 'x');
    state[`done${i}`] = {
        id: `done${i}`, title: `Video ${i}`, url: `https://example.com/${i}`, thumbnail: 'https://example.com/k.jpg',
        status: 'completed', progress: 100, filePath, fileSize: 1,
        completedAt: new Date(Date.now() - 90 * 864e5).toISOString()
    };
}
state.err = { id: 'err', title: 'Hata', url: 'https://example.com/e', status: 'error:ağ', errorDetail: 'ağ', quality: 'best' };
state.half = { id: 'half', title: 'Yarım', url: 'https://example.com/h', status: 'downloading', progress: 40, quality: 'best' };
fs.writeFileSync(path.join(appData, 'uniget', 'downloads-state.json'), JSON.stringify(state));
// Geçerli boyutta ama çalıştırılamayan yt-dlp (antivirüs/yarım indirme durumu)
fs.writeFileSync(path.join(binDir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'), Buffer.alloc(1100000));

const post = (url, body = {}) => fetch(base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-UniGet-Client': 'desktop' },
    body: JSON.stringify(body)
});
const list = async () => (await fetch(`${base}/api/downloads`)).json();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
    const child = spawn(process.execPath, ['server.js'], {
        cwd: rootDir,
        env: { ...process.env, PORT: String(port), APPDATA: appData, UNIGET_DOWNLOAD_DIR: dir, UNIGET_TEST_DISABLE_RUNNER: '1' },
        stdio: 'ignore'
    });
    try {
        for (let i = 0; i < 80; i++) {
            try { await fetch(`${base}/api/health`); break; } catch { await sleep(100); }
        }

        let items = await list();
        assert.strictEqual(Object.values(items).filter((d) => d.thumbnail).length, 3, 'eski kayıtlar kapağını kaybetti');
        assert.strictEqual(items.half?.status, 'paused', 'yarım kalan indirme yeniden başlatmada kayboldu');

        await post('/api/action', { id: 'err', action: 'resume' });
        assert.strictEqual((await list()).err.status, 'queued', 'hatalı indirme yeniden denenemiyor');

        for (const route of ['/api/info', '/api/validate-media']) {
            const res = await post(route, { url: 'https://example.com/v' });
            assert.strictEqual(res.status, 500, `${route} bozuk yt-dlp'de hata döndürmüyor`);
        }
        assert.strictEqual(child.exitCode, null, 'bozuk yt-dlp sunucuyu düşürdü');

        const media = await fetch(`${base}/api/media/done0`, { headers: { Range: 'bytes=0-0' } });
        assert.strictEqual(media.status, 206, 'video uygulama içinde sarılamıyor');
        for (const id of ['yok', 'err', '..%2F..%2Fconfig.json']) {
            assert.strictEqual((await fetch(`${base}/api/media/${id}`)).status, 404, `/api/media/${id} dosya sızdırıyor`);
            assert.strictEqual((await fetch(`${base}/api/thumb/${id}`)).status, 404, `/api/thumb/${id} dosya sızdırıyor`);
        }
        assert.strictEqual((await post('/api/copy-file', { id: 'yok' })).status, 404, 'olmayan dosya kopyalandı sayılıyor');

        await post('/api/action', { id: 'done1', action: 'cancel' });
        fs.writeFileSync(path.join(dir, 'ek.mp4'), 'x');
        await sleep(50);
        items = await list();
        assert.ok(!items.done1 && !Object.values(items).some((d) => d.title === 'v1'), 'listeden kaldırılan kayıt geri geldi');
        assert.ok(fs.existsSync(state.done1.filePath), 'listeden kaldırmak dosyayı sildi');
        fs.unlinkSync(path.join(dir, 'ek.mp4'));

        await post('/api/clear-completed');
        fs.writeFileSync(path.join(dir, 'yeni.mp4'), 'x'); // disk taramasını tetikler
        await sleep(50);
        items = Object.values(await list()).filter((d) => d.status === 'completed');
        assert.deepStrictEqual(items.map((d) => d.title), ['yeni'], 'temizlenen kayıtlar geri geldi');
        assert.ok(fs.existsSync(state.done0.filePath), 'temizleme dosyayı sildi');

        const mainSrc = fs.readFileSync(path.join(rootDir, 'main.js'), 'utf8');
        assert.strictEqual((mainSrc.match(/new BrowserWindow\(/g) || []).length, 1, 'ana pencere dışında pencere açılıyor');
        const preloadSrc = fs.readFileSync(path.join(rootDir, 'preload.js'), 'utf8');
        assert.ok(!/\b(shell|clipboard)\b[^\n]*require\('electron'\)/.test(preloadSrc), "sandbox'lı preload'da shell/clipboard yok");
    } finally {
        child.kill();
        await sleep(300);
        fs.rmSync(appData, { recursive: true, force: true });
    }
})().catch((error) => {
    console.error(error);
    process.exit(1);
});

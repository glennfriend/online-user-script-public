// ==UserScript==
// @name         HBO Max 播放不變暗
// @name:en      HBO Max No Dim
// @namespace    https://github.com/glennfriend/online-user-script-public
// @version      1.3.0
// @description  HBO Max 播放影片時，拖時間軸、調音量或叫出控制列，畫面不再整個變暗；前進後退載入時，畫面中間也不再出現一團黑影。控制列與載入轉圈照常顯示，只拿掉蓋在影片上的黑色遮罩。調整音量（例如按上下鍵）時，右上角顯示目前音量百分比。
// @author       Glenn
// @updateURL    https://raw.githubusercontent.com/glennfriend/online-user-script-public/main/hbomax-no-dim.user.js
// @downloadURL  https://raw.githubusercontent.com/glennfriend/online-user-script-public/main/hbomax-no-dim.user.js
// @match        *://*.hbomax.com/*
// @match        *://*.max.com/*
// @grant        GM_addStyle
// @run-at       document-end
// @noframes
// ==/UserScript==

/*
 * HBO Max 播放不變暗 — 使用說明
 * ============================================================================
 * 用途：HBO Max 每次顯示控制列（拖時間軸、調音量、動滑鼠）時，會在影片上下
 *       各蓋一層黑色漸層（上方約 65%、下方約 85% 不透明），讓整個畫面變暗。
 *       此腳本把這兩層漸層拿掉，控制列與按鈕照常顯示、照常運作。
 *       裝好即自動運作，無需操作。
 *
 * 做法：只注入 CSS，不移除、不改動任何 DOM 節點（HBO Max 是 React 應用，
 *       直接移除它管理的節點可能讓播放器出錯）。
 *
 * 低調執行（1.2.0 起）：HBO Max 前面有 Akamai Bot Manager，曾在使用期間出現
 *   「Access Denied」/ 網站 JS 全部 403。原因尚未確認（也可能是廣告阻擋器擋到
 *   Akamai 的偵測程式），但為了把腳本被偵測的機會降到最低：
 *   - @grant GM_addStyle → 腳本跑在 Tampermonkey 的隔離環境，網頁 JS 看不到
 *     腳本的任何函式或變數；只留下一個 <style>。
 *   - @run-at document-end → 等網頁結構載完才注入，不在 Akamai 早期檢查時動作。
 *   - 不使用 MutationObserver 監看整個網頁，自我檢查改為低頻輪詢、有時限。
 *   被擋時的恢復方式：清除 hbomax.com 的 Cookie 與網站資料後重新登入。
 *
 * 處理的元素（實測 DOM 結構）：
 *   [data-testid="protection_layer"]  控制列底下的「保護層」，裡面是
 *       TopGradient / BottomGradient 兩個漸層 div。正常控制列與
 *       QuickCatchupOverlay 內都用同一種保護層，一併處理。
 *   [data-testid="buffering"] 裡的 StyledProtection  前進後退載入時，轉圈圖示
 *       底下墊的黑色方塊（約 200px、blur 75px、opacity 0.75），看起來像畫面中間
 *       一團黑影。只隱藏這塊黑底，轉圈圖示（player-ux-loading-circle）照常顯示。
 *       這塊沒有 data-testid，只能用 styled-components 的元件名稱
 *       「StyledProtection」比對 class；改版時這裡最可能失效。
 *
 * 音量提示（1.3.0 起）：
 *   調整音量時（上下鍵、音量滑桿、靜音鍵都算），播放器右上角顯示「🔊 65%」，
 *   約 1 秒後淡出；靜音或 0% 時顯示「🔇」。
 *   - 讀的是 <video> 的 volume / muted，監聽 volumechange 事件，不攔截、不改寫
 *     HBO Max 自己的按鍵處理，音量照樣由 HBO Max 調整與記憶。
 *   - 只在「剛有使用者操作」（1.5 秒內按鍵、點擊或滾輪）時顯示，避免影片載入時
 *     網站自己設定音量也跳出提示。
 *   - 若按了上下鍵卻沒有任何 volumechange，console 會警告一次：代表 HBO Max 的
 *     上下鍵不是調音量，或音量不是透過 <video> 控制，此功能需要調整。
 *
 * 刻意不處理：
 *   - [data-testid="track_selector"] 字幕 / 音軌選單的半透明黑底：那是選單背景，
 *     拿掉會讓選單文字難以閱讀。
 *   - [data-testid="ratings_advisories"] 片頭分級提示的漸層：只在片頭短暫出現。
 *
 * 已知限制：
 *   - 拿掉漸層後，影片很亮的畫面上，白色的控制列文字與時間會比較難看清楚。
 *
 * 外部相依：data-testid="protection_layer"。HBO Max 改版若換掉這個屬性，
 * 腳本會在 console 顯示警告（見下方 SELF-CHECK），此時要更新 selector。
 * ============================================================================
 */

(function () {
    'use strict';

    const LOG = '[HBO Max 播放不變暗 v1.3.0]';

    // ── 站台描述：改版時只需要改這裡 ─────────────────────────────────────
    const SELECTORS = {
        video: 'video[data-testid="VideoElement"]',
        protectionLayer: '[data-testid="protection_layer"]',
        bufferingBackdrop: '[data-testid="buffering"] [class*="StyledProtection"]',
    };

    // ── 模組 1：注入 CSS ────────────────────────────────────────────────
    // 透過 GM_addStyle 注入（隔離環境），不在網頁 JS 環境留下任何程式。
    function injectCss() {
        if (typeof GM_addStyle !== 'function') {
            throw new Error('GM_addStyle 不存在：請確認腳本管理器支援，且 metadata 有 @grant GM_addStyle');
        }
        GM_addStyle(`
            ${SELECTORS.protectionLayer},
            ${SELECTORS.protectionLayer} > * {
                background: none !important;
                background-image: none !important;
            }
            ${SELECTORS.bufferingBackdrop} {
                display: none !important;
            }
        `);
    }

    // ── 模組 2：自我檢查 ────────────────────────────────────────────────
    // 播放器出現後，若在一段時間內都找不到保護層，代表網站可能改版、selector 失效，
    // 明確在 console 警告，而不是默默沒有效果。
    // 保護層只在控制列出現時才掛上，因此只要「出現過一次」就算通過。
    // 刻意用低頻輪詢（每 3 秒一次 querySelector）而不是 MutationObserver，
    // 且整體有時限，時間到就停，不長期駐留。
    function selfCheck() {
        const POLL_MS = 3000;
        const WAIT_AFTER_VIDEO_MS = 60000;   // 看到播放器後，最多等多久找保護層
        const GIVE_UP_MS = 30 * 60000;       // 一直沒進播放頁就放棄檢查（例如停在首頁）
        const startedAt = Date.now();
        let videoSeenAt = 0;

        const timer = setInterval(() => {
            if (document.querySelector(SELECTORS.protectionLayer)) {
                console.info(LOG, '已找到控制列遮罩，已移除變暗效果');
                clearInterval(timer);
                return;
            }
            const now = Date.now();
            if (!videoSeenAt && document.querySelector(SELECTORS.video)) videoSeenAt = now;
            if (videoSeenAt && now - videoSeenAt > WAIT_AFTER_VIDEO_MS) {
                console.warn(LOG, `播放器已出現 ${WAIT_AFTER_VIDEO_MS / 1000} 秒，但一直找不到 ${SELECTORS.protectionLayer}。` +
                    'HBO Max 可能改版了，腳本需要更新 selector。');
                clearInterval(timer);
                return;
            }
            if (!videoSeenAt && now - startedAt > GIVE_UP_MS) clearInterval(timer);
        }, POLL_MS);
    }

    // ── 模組 3：音量提示 ────────────────────────────────────────────────
    function volumeOsd() {
        const USER_INPUT_WINDOW_MS = 1500;   // 多久內有使用者操作，才把音量變化當成使用者調的
        const SHOW_MS = 1000;                // 顯示多久後淡出
        const KEY_CHECK_MS = 600;            // 按上下鍵後等多久沒 volumechange 就警告
        let lastInputAt = 0;
        let el = null;
        let hideTimer = 0;
        let keyCheckTimer = 0;
        let warnedNoVolumeChange = false;

        const markInput = () => { lastInputAt = Date.now(); };
        for (const type of ['keydown', 'pointerdown', 'wheel']) {
            document.addEventListener(type, markInput, { capture: true, passive: true });
        }

        // 健康檢查：按上下鍵卻一直沒有 volumechange → 誠實警告一次
        document.addEventListener('keydown', (e) => {
            if (warnedNoVolumeChange || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
            if (!document.querySelector(SELECTORS.video)) return;
            clearTimeout(keyCheckTimer);
            keyCheckTimer = setTimeout(() => {
                warnedNoVolumeChange = true;
                console.warn(LOG, '按了上下鍵但 <video> 沒有發生 volumechange。HBO Max 的上下鍵可能不是調音量，' +
                    '或音量不是透過 <video> 控制，音量提示需要調整。');
            }, KEY_CHECK_MS);
        }, { capture: true, passive: true });

        function ensureEl() {
            // 全螢幕時只有全螢幕元素裡的東西看得到，所以每次顯示前都確認掛載位置
            const parent = document.fullscreenElement || document.body;
            if (!el) {
                el = document.createElement('div');
                el.style.cssText = [
                    'position:fixed', 'top:24px', 'right:32px', 'z-index:2147483647',
                    'pointer-events:none', 'padding:8px 16px', 'border-radius:10px',
                    'background:rgba(0,0,0,.6)', 'color:#fff', 'font-size:20px', 'font-weight:600',
                    'font-family:system-ui,sans-serif', 'letter-spacing:1px',
                    'transition:opacity .25s', 'opacity:0',
                ].join(';');
            }
            if (el.parentElement !== parent) parent.appendChild(el);
            return el;
        }

        // volumechange 不會冒泡，用 capture 在 document 上接，換集數換 <video> 也接得到
        document.addEventListener('volumechange', (e) => {
            const video = e.target;
            if (!(video instanceof HTMLMediaElement)) return;
            clearTimeout(keyCheckTimer);                       // 有音量變化 → 健康檢查通過
            if (Date.now() - lastInputAt > USER_INPUT_WINDOW_MS) return;
            const vol = Math.round(video.volume * 100);
            const silent = video.muted || vol === 0;
            const box = ensureEl();
            box.textContent = silent ? `🔇 ${video.muted ? '靜音' : '0%'}` : `🔊 ${vol}%`;
            box.style.opacity = '1';
            clearTimeout(hideTimer);
            hideTimer = setTimeout(() => { box.style.opacity = '0'; }, SHOW_MS);
        }, true);
    }

    for (const [name, fn] of [['injectCss', injectCss], ['selfCheck', selfCheck], ['volumeOsd', volumeOsd]]) {
        try {
            fn();
        } catch (err) {
            console.error(LOG, `${name} 失敗：`, err);
        }
    }
})();

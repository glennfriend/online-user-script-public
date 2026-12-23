// ==UserScript==
// @name         HBO Max 播放不變暗
// @name:en      HBO Max No Dim
// @namespace    https://github.com/glennfriend/online-user-script-public
// @version      1.2.0
// @description  HBO Max 播放影片時，拖時間軸、調音量或叫出控制列，畫面不再整個變暗；前進後退載入時，畫面中間也不再出現一團黑影。控制列與載入轉圈照常顯示，只拿掉蓋在影片上的黑色遮罩。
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

    const LOG = '[HBO Max 播放不變暗 v1.2.0]';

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

    for (const [name, fn] of [['injectCss', injectCss], ['selfCheck', selfCheck]]) {
        try {
            fn();
        } catch (err) {
            console.error(LOG, `${name} 失敗：`, err);
        }
    }
})();

import { Feather } from "@expo/vector-icons";
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import WebView, { WebViewNavigation } from "react-native-webview";

import { isBenignNavigationAbort, isBraveSearchHost, shouldApplySource, withBraveSummaryOff } from "@/lib/navigationSource";
import { BRAVE_SEARCH_AVAILABLE } from "@/lib/settingsSchema";

export type BrowserViewHandle = {
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  stopLoading: () => void;
  injectScript: (script: string) => void;
};

export type BrowserError = {
  description: string;
  code: number;
  url: string;
};

type Props = {
  url: string;
  forceDarkMode?: boolean;
  onUrlChange?: (url: string) => void;
  onTitleChange?: (title: string) => void;
  onLoadStart?: () => void;
  onLoadEnd?: () => void;
  onLoadProgress?: (progress: number) => void;
  onCanGoBack?: (can: boolean) => void;
  onCanGoForward?: (can: boolean) => void;
  onNavigationRequest?: (url: string) => void;
  /** A navigation to the withdrawn Brave Search endpoint was refused. */
  onBraveBlocked?: (url: string) => void;
  onError?: (err: BrowserError) => void;
  onAiHideResult?: (success: boolean) => void;
  onTextSelection?: (text: string) => void;
  onScrollAtTop?: (atTop: boolean) => void;
  onPullGesture?: (type: string, dy: number) => void;
  onPopupBlocked?: () => void;
  onDownloadRequest?: (url: string, filename: string) => void;
  onContextRequest?: (info: { kind: "link" | "image"; url: string }) => void;
  onPermissionRequest?: (req: {
    origin: string;
    resources: string[];
    grant: () => void;
    deny: () => void;
  }) => void;
  /**
   * A page asked for its location. The app answers with
   * BrowserViewHandle.injectScript(`window.__hwbGeoAnswer(id, allowed)`).
   * Nothing is granted until the user answers.
   */
  onGeolocationRequest?: (req: { id: string; origin: string }) => void;
  popupBlockEnabled?: boolean;
  customUserAgent?: string;
  firewallCheck?: (url: string) => boolean;
  extraInjectedJS?: string;
  // True for an incognito/private tab. Isolates the page's own storage so
  // private data never reaches normal mode and vice versa.
  isPrivate?: boolean;
};

const BLOCKED_SCHEMES = ["javascript:", "data:", "file:", "intent:", "vbscript:", "blob:"];

// ─── Google AI element selectors ─────────────────────────────────────────────
// Candidate list, used only for CONFIRMATION by the injected script. It is NOT
// the stylesheet: the weak obfuscated classes below (.ULSxyf, .I6TXqe, .TQc1id,
// .M8OgIe, .Kevs9, .LLtSOc, ...) are rotated by Google and are also applied to
// ordinary result cards, related-search blocks and pagination containers, so the
// CSS rule set uses HWB_AI_STRONG_SELECTORS instead.
const GOOGLE_AI_SELECTORS = [
  ".SOVli", ".M8OgIe", ".zxU76d", ".YyVfkd", ".I6TXqe", ".ULSxyf",
  ".Wt6efb", ".sATSHe", ".kHMNrc", ".OJXvsb", ".TQc1id", ".c2xzTb",
  ".pGEuQe", ".LLtSOc", ".oIk2Cb",
  "[jsname='rymPhb']",
  "[data-feature-id='GENERATIVE_AI_OVERVIEW']",
  "[data-content-feature='1']",
  "a[href*='udm=50']",
  "[data-name='AI Mode']",
  ".LFM2Fb",
  "[jsname='kEVIq']",
  "[data-async-type='ai_mode_entry']",
  ".XqA0Kb",
  "#m-x-content",
  "[data-attrid='AI Overview']",
  "[aria-label='AI Overview']",
  "[data-rl='ai_overview']",
  "[data-async-context*='ai_overview']",
  "[data-attnms]",
  ".Kevs9",
  "button[jsname='B6rgad']",
].join(",");

// Positively-identified AI markers only: each carries a semantic attribute that
// names the AI feature, so hiding a match cannot remove an organic card. This is
// the ONLY selector set that goes into the stylesheet.
const HWB_AI_STRONG_SELECTORS = [
  "#m-x-content",
  "[data-attrid='AI Overview']",
  "[aria-label='AI Overview']",
  "[data-rl='ai_overview']",
  "[data-async-context*='ai_overview']",
  "[data-attnms]",
  "[data-feature-id='GENERATIVE_AI_OVERVIEW']",
].join(",");

// Whole-container rules: remove an AI-only card (header + content) and the AI
// Mode tab item.
//
// data-hveid is a HARD BOUNDARY. Live Google markup proves why: on multi-result
// queries (e.g. "pasta recipe") Google wraps the AI Overview AND all organic
// results in ONE data-hveid container (~3112px, containing 5 organic h3), so
// "[data-hveid]:has(#m-x-content)" removes the entire results list and leaves
// only "People also search for" / "More search results". Measured on live
// Google All: that rule alone drops visible organic results 5 -> 0.
// No rule here may ever key on a data-hveid element.
const GOOGLE_AI_BLOCK_RULES = [
  ".iVzeVc:has([data-attrid='VisualDigestGeneratedDescription'])",
].join(",");

// Pre-paint nav rule. The AI Mode slot must be hidden by CSS, not by JS: the
// injected script runs after first paint, which is exactly the millisecond flash
// seen when opening a search or switching tabs. Measured on live Google (All,
// Web, Images): this selector matches exactly ONE node — the AI Mode listitem —
// and zero nodes containing an organic h3, across every mode tested. The
// [href*='/search'] guard keeps look-alike udm=50 links on other Google
// properties from hiding a real tab.
const GOOGLE_AI_NAV_RULES = [
  "[role='navigation'] [role='listitem']:has(a[href*='/search'][href*='udm=50'])",
].join(",");

// ─── DuckDuckGo AI element selectors ─────────────────────────────────────────
const DDG_AI_SELECTORS = [
  // AI answer blocks in results
  ".dg-api-result",
  ".zci-wrapper",
  ".zci",
  "[data-testid='dg-result']",
  ".answer__title",
  ".answer",
  ".js-carousel",
  ".result--more--btn",
  ".ia-module",
  "[class*='AIAnswer']",
  "[class*='ai-result']",
  // AI Chat nav button in header
  "a[href='/chat']",
  "a[href*='duckduckgo.com/chat']",
  "[data-testid='duckbar-ai-chat']",
  ".nav-link--chat",
  ".nav--ai",
  ".header-nav--ai",
  // DuckAssist promo banners
  "[class*='duckassist']",
  "[class*='DuckAssist']",
].join(",");

// ─── Brave Search AI selectors ────────────────────────────────────────────────
const BRAVE_AI_SELECTORS = [
  // AI Summary block
  "#summarizer",
  ".answer-summary",
  ".snippet--faq",
  "[data-type='summarizer']",
  ".ai-answer",
  ".summarizer-answer",
  "[class*='Summarizer']",
  "[class*='summarizer']",
  ".infobox",
  // Leo AI chat button and sidebar
  "#show-leo-button",
  "#leo-sidebar",
  "#leo-panel",
  "#leo-main",
  ".show-leo-button",
  "[class*='LeoButton']",
  "[class*='leo-button']",
  "button[aria-label*='Leo']",
  "button[title*='Leo']",
  "[data-testid='leo-button']",
  // "Summarize with AI" action buttons
  "button[data-key='summarize']",
  "[class*='summarize-btn']",
].join(",");

// ─── Google AI hide script ────────────────────────────────────────────────────
// Strategy 1 (PRIMARY): Force udm=14 in URL — silently overrides history methods.
// Strategy 2 (BACKUP): CSS hide + continuous DOM monitoring.
const GOOGLE_AI_HIDE_SCRIPT = `
(function() {
  'use strict';
  try {
    // ─── Strategy 1: Force udm=14 in current URL ───
    function forceUdm14() {
      var u = window.location.href;
      if (!u || u.indexOf('google.') === -1) return;
      var cleaned = u.split('#')[0];
      var hash = u.split('#')[1] || '';
      var base = cleaned.split('?')[0];
      var qs = cleaned.split('?')[1] || '';
      var params = qs ? qs.split('&').filter(Boolean) : [];
      var hasUdm14 = false;
      var hasTbm = false;
      var hasExplicitUdm = false;
      var i, p, eq;
      var newParams = [];
      for (i = 0; i < params.length; i++) {
        p = params[i];
        eq = p.indexOf('=');
        var key = eq > -1 ? p.substring(0, eq) : p;
        var val = eq > -1 ? p.substring(eq + 1) : '';
        if (key === 'tbm' || key.indexOf('tbm') === 0) {
          hasTbm = true;
        }
      }
      for (i = 0; i < params.length; i++) {
        p = params[i];
        eq = p.indexOf('=');
        var key = eq > -1 ? p.substring(0, eq) : p;
        var val = eq > -1 ? p.substring(eq + 1) : '';
        if (key === 'udm' || key === 'udm ') {
          if (val === '14') { hasUdm14 = true; newParams.push(p); }
          else if (val === '50') { hasUdm14 = true; newParams.push('udm=14'); }
          else { hasExplicitUdm = true; newParams.push(p); }
        } else {
          newParams.push(p);
        }
      }
      // Only AI Mode (udm=50) is forced to Web mode (udm=14) above.
      // Explicit verticals (udm=2 Images, other udm values) and true "All"
      // (no udm / no tbm) are preserved exactly. Do NOT append udm=14 here:
      // that would rewrite Google's All tab into Web mode and trigger a
      // client re-render that wipes/intermittently rebuilds the results.
      var newQs = newParams.join('&');
      var newUrl = base + '?' + newQs + (hash ? '#' + hash : '');
      if (newUrl !== u && !window.__hwb_google_replacing) {
        window.__hwb_google_replacing = true;
        window.history.replaceState({}, '', newUrl);
        window.__hwb_google_replacing = false;
      }
    }
    forceUdm14();

    // ─── Override history.pushState / replaceState to inject udm=14 ───
    if (!window.__hwb_history_overridden) {
      window.__hwb_history_overridden = true;
      var origPushState = window.history.pushState;
      var origReplaceState = window.history.replaceState;
      function injectUdm14(url) {
        if (!url || typeof url !== 'string' || url.indexOf('google.') === -1) return url;
        try {
          var hash = url.split('#')[1] || '';
          var cleaned = url.split('#')[0];
          var base = cleaned.split('?')[0];
          var qs = cleaned.split('?')[1] || '';
          var params = qs ? qs.split('&').filter(Boolean) : [];
          var hasUdm14 = false;
          var hasTbm = false;
          var hasExplicitUdm = false;
          var newParams = [];
          for (var j = 0; j < params.length; j++) {
            var k = params[j].split('=')[0];
            if (k === 'tbm' || k.indexOf('tbm') === 0) {
              hasTbm = true;
            }
          }
          for (var j = 0; j < params.length; j++) {
            var k = params[j].split('=')[0];
            var v = params[j].split('=')[1];
            if (k === 'udm' || k === 'udm ') {
              if (v === '14') { hasUdm14 = true; newParams.push(params[j]); }
              else if (v === '50') { hasUdm14 = true; newParams.push('udm=14'); }
              else { hasExplicitUdm = true; newParams.push(params[j]); }
            } else {
              newParams.push(params[j]);
            }
          }
          // Only AI Mode (udm=50) is forced to Web mode above.
          // Google's "All" tab (no udm / no tbm) and explicit verticals are
          // preserved — do NOT append udm=14, or the SPA nav rewrites All into Web.
          var newQs = newParams.join('&');
          return base + '?' + newQs + (hash ? '#' + hash : '');
        } catch(e) { return url; }
      }
      window.history.pushState = function(state, unused, url) {
        if (typeof url === 'string') url = injectUdm14(url);
        var r = origPushState.call(this, state, unused, url);
        hwbAfterNav();
        return r;
      };
      window.history.replaceState = function(state, unused, url) {
        if (typeof url === 'string') url = injectUdm14(url);
        var r = origReplaceState.call(this, state, unused, url);
        hwbAfterNav();
        return r;
      };
      // Override onpopstate for back/forward
      var origOnPopState = window.onpopstate;
      window.onpopstate = function(event) {
        setTimeout(function() { forceUdm14(); hwbAfterNav(); }, 50);
        if (origOnPopState) return origOnPopState.apply(this, arguments);
      };
    }

    // ─── Strategy 2: CSS hide (backup) ───
    // Strong AI markers only. Weak obfuscated classes are never in the
    // stylesheet: they also match organic cards and related-search blocks.
    // The nav rule is here so the AI Mode slot is hidden BEFORE first paint
    // (this script runs at document start) and stays hidden across SPA tab
    // switches without waiting for JS — that is what removes the flash.
    function ensureAiStyle() {
      try {
        if (document.getElementById('hwb-ai-hide')) return true;
        var host = document.head || document.documentElement;
        if (!host) return false;
        var s = document.createElement('style');
        s.id = 'hwb-ai-hide';
        s.textContent = ${JSON.stringify(HWB_AI_STRONG_SELECTORS + "," + GOOGLE_AI_BLOCK_RULES + "," + GOOGLE_AI_NAV_RULES + "{display:none!important;}")};
        host.appendChild(s);
        return true;
      } catch (e) { return false; }
    }
    // At document start documentElement may not exist yet; retry once it does so
    // the nav rule is in place before the tab strip paints.
    if (!ensureAiStyle()) {
      var styleTimer = setInterval(function() {
        if (ensureAiStyle()) clearInterval(styleTimer);
      }, 10);
      setTimeout(function() { clearInterval(styleTimer); }, 2000);
    }

    // ─── Hide the smallest safe AI Overview container of an AI element ───
    function hideAiBlock(el) {
      // Recipe: verify connected (a transient/mutating node may not be attached yet)
      if (!el || !el.style || !el.isConnected) return;
      var cur = el;
      var i = 0;
      while (cur && cur !== document.body && i < 15) {
        if (cur.id === 'search' || cur.id === 'main') break; // boundary: results area
        if (cur.getAttribute) {
          var al = cur.getAttribute('aria-label') || '';
          var ad = cur.getAttribute('data-attrid') || '';
          var ar = cur.getAttribute('data-rl') || '';
          var ac = cur.getAttribute('data-async-context') || '';
          // Hide ONLY at a confirmed AI container, then return immediately.
          if (cur.id === 'm-x-content' || al === 'AI Overview' || ad === 'AI Overview' || ar === 'ai_overview' || ac.indexOf('ai_overview') !== -1) {
            cur.style.setProperty('display', 'none', 'important');
            return;
          }
          // data-hveid is stamped on organic/related result cards (and shared
          // containers during transient DOM states). NEVER hide or climb across
          // it — that would hide normal All results and cause the incomplete /
          // "More search results" intermediate state. Treat it as a boundary.
          if (cur.getAttribute('data-hveid')) break;
        }
        cur = cur.parentElement;
        i++;
      }
      // No confirmed AI container above. Hide the element itself ONLY when it is
      // positively AI-specific (a semantic AI marker). A weak rotated class hit
      // inside an ordinary result card must never be hidden: that removes the
      // organic card with it (measured on live Google All).
      if (el.matches && el.matches(${JSON.stringify(HWB_AI_STRONG_SELECTORS)})) {
        el.style.setProperty('display', 'none', 'important');
      }
    }

    // ─── Is this href a real Google Search AI Mode URL? ───
    // The substring alone is not enough: other Google properties accept a udm
    // param, and a nav slot must never be hidden on a look-alike link.
    function isAiModeHref(href) {
      if (!href || href.indexOf('udm=50') === -1) return false;
      var q = href.split('?')[0];
      var path = q.indexOf('://') !== -1 ? q.substring(q.indexOf('/', q.indexOf('://') + 3)) : q;
      return path.indexOf('/search') === 0;
    }

    // ─── Return true only for a nav slot that hosts nothing but AI Mode ───
    // Live Google (Nov 2026) markup: the tab bar is
    //   div[role='navigation'] > .GG4mbd > .Xk7zJc > ... > .beZ0tf[role='list']
    //   > div[role='listitem']                     <-- the hideable slot
    //   > div.olrp5b > a.XVMlrc.C6AK7c[href*='udm=50'] > ... > span "AI Mode"
    // role='tab' and .hdtb-mitem match ZERO nodes today, so slot detection must
    // be driven by the URL and validated structurally before hiding.
    function isDedicatedAiSlot(slot) {
      if (!slot || !slot.querySelectorAll) return false;
      if (slot.id === 'search' || slot.id === 'main') return false;
      if (slot.querySelectorAll('a h3').length) return false; // never an organic card
      var links = slot.querySelectorAll('a[href]');
      if (!links.length) return false;
      var sawAi = false;
      for (var k = 0; k < links.length; k++) {
        if (!isAiModeHref(links[k].getAttribute('href'))) return false;
        sawAi = true;
      }
      return sawAi;
    }

    function hideAiSlot(slot) {
      if (!slot || !slot.style) return false;
      slot.style.setProperty('display', 'none', 'important');
      // Marker so the observer can skip re-renders inside an already-hidden slot.
      try { slot.setAttribute('data-hwb-ai-slot', '1'); } catch (e) {}
      return true;
    }

    // ─── Hide the whole AI Mode tab item (removes its slot, no blank gap) ───
    function hideAiTab(el) {
      if (!el || !el.style) return;
      // Preferred path: walk up to the nearest nav list item that hosts only
      // AI Mode links, and hide that exact slot (not the whole nav strip).
      var slot = el;
      var s = 0;
      while (slot && slot !== document.body && s < 6) {
        var sRole = slot.getAttribute ? slot.getAttribute('role') : null;
        if (sRole === 'listitem') break;
        slot = slot.parentElement;
        s++;
      }
      if (slot && slot !== document.body && isDedicatedAiSlot(slot)) {
        hideAiSlot(slot);
        return;
      }
      // Legacy structure path (older Google templates).
      var cur = el;
      var i = 0;
      while (cur && cur !== document.body && i < 8) {
        if (cur.getAttribute) {
          var role = cur.getAttribute('role');
          var dat = cur.getAttribute('data-async-type') || '';
          var cn = String(cur.className || '');
          if (role === 'tab' || dat.indexOf('ai_mode') !== -1 || cn.indexOf('hdtb-mitem') !== -1 || cn.indexOf('XqA0Kb') !== -1 || cn.indexOf('sATSHe') !== -1 || cn.indexOf('LFM2Fb') !== -1) {
            cur.style.setProperty('display', 'none', 'important');
            return;
          }
          // Never climb past the nav list, or the whole tab strip disappears.
          if (role === 'list' || role === 'navigation') return;
        }
        cur = cur.parentElement;
        i++;
      }
      el.style.setProperty('display', 'none', 'important');
    }

    // ─── Post-navigation pass ───
    // Run after every SPA navigation commit: Google rebuilds the tab strip on nav,
    // so the AI Mode slot comes back. Scope is one narrow query on the nav strip
    // only — never a document-wide scan.
    function hwbAfterNav() {
      try {
        forceUdm14();
      } catch (e) {}
      try {
        var nav = document.querySelector("[role='navigation']");
        if (!nav || !nav.querySelectorAll) return;
        var links = nav.querySelectorAll("a[href*='udm=50']");
        for (var n = 0; n < links.length; n++) hideAiTab(links[n]);
      } catch (e) {}
    }

    // ─── Confirm an element sits inside a real AI container ───
    // Semantic markers only. Weak rotated classes are deliberately excluded: they
    // also appear on ordinary result cards, so "confirming" on them would let the
    // text fallback hide an organic block.
    function findAiMarker(el) {
      var cur = el;
      var i = 0;
      while (cur && cur !== document.body && i < 15) {
        if (cur.id === 'search' || cur.id === 'main') return null;
        if (cur.getAttribute) {
          var al = cur.getAttribute('aria-label') || '';
          var ad = cur.getAttribute('data-attrid') || '';
          var ar = cur.getAttribute('data-rl') || '';
          var ac = cur.getAttribute('data-async-context') || '';
          if (cur.id === 'm-x-content' || al === 'AI Overview' || ad === 'AI Overview' || ar === 'ai_overview' || ac.indexOf('ai_overview') !== -1) return cur;
          if (cur.getAttribute('data-hveid')) return null;
        }
        cur = cur.parentElement;
        i++;
      }
      return null;
    }

    // ─── Route one candidate element to the correct hide path ───
    function isElementNode(el) {
      return !!el && typeof el === 'object' && !!el.querySelectorAll && !!el.getAttribute;
    }

    function handleAiElement(el) {
      if (!isElementNode(el)) return;
      var href = el.getAttribute('href') || '';
      var isTab = String(el.tagName || '').toUpperCase() === 'A' && isAiModeHref(href);
      var isTabEl = el.getAttribute('data-async-type') === 'ai_mode_entry' || el.getAttribute('data-name') === 'AI Mode' || el.getAttribute('jsname') === 'kEVIq' || el.getAttribute('jsname') === 'B6rgad' || String(el.className || '').indexOf('XqA0Kb') !== -1;
      if (isTab || isTabEl) { hideAiTab(el); } else { hideAiBlock(el); }
    }

    // ─── Main hide pass ───
    function hideAi(root) {
      if (!root || !root.querySelectorAll) return;
      try {
        // A mutation may insert the AI nav link or its slot AS the added node, in
        // which case querySelectorAll below would miss it (it only returns
        // descendants).
        if (root !== document.body) handleAiElement(root);
        var els = root.querySelectorAll(${JSON.stringify(GOOGLE_AI_SELECTORS)});
        for (var i = 0; i < els.length; i++) {
          handleAiElement(els[i]);
        }
        // Text fallback: headings only, and only inside confirmed AI containers.
        var heads = root.querySelectorAll('h1,h2,h3');
        for (var j = 0; j < heads.length; j++) {
          var h = heads[j];
          var txt = (h.textContent || '').trim();
          if (/^AI\s*Overview/i.test(txt)) {
            if (findAiMarker(h)) hideAiBlock(h);
          }
        }
      } catch(e2) {}
    }

    hideAi(document.body);

    // Set up MutationObserver only once
    if (!window.__hwb_g_obs) {
      window.__hwb_g_obs = true;
      // Narrow re-check for the AI Mode nav slot. Scoped to the nav strip only:
      // no document-wide scan.
      function recheckAiSlot(anchor) {
        if (!anchor || anchor.tagName !== 'A') return;
        var href = anchor.getAttribute('href') || '';
        if (href.indexOf('udm=50') === -1) return;
        hideAiTab(anchor);
      }
      new MutationObserver(function(ms) {
        // Run synchronously: the CSS nav rule already keeps the slot hidden, but
        // an inline style must be applied in the SAME frame a re-rendered slot is
        // inserted. A 50ms debounce let a rebuilt slot paint for one frame — that
        // was the visible flash on tab switches.
        for (var q = 0; q < ms.length; q++) {
          var m = ms[q];
          if (m.type === 'attributes') {
            // Relabel / re-target of an existing nav link (no childList event).
            recheckAiSlot(m.target);
            continue;
          }
          for (var a = 0; a < m.addedNodes.length; a++) {
            var n = m.addedNodes[a];
            if (!n || n.nodeType !== 1) continue;
            // Ignore re-renders inside an already-hidden AI slot: nothing to do.
            if (n.closest && n.closest('[data-hwb-ai-slot]')) continue;
            hideAi(n);
          }
        }
      }).observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['href'],
      });
    }

    // Bounded late-render pass. The stylesheet already hides positively
    // identified AI content the moment it paints, so this only re-checks the nav
    // strip (single narrow query, never a document-wide scan).
    var intervalCount = 0;
    var interval = setInterval(function() {
      try {
        var nav = document.querySelector("[role='navigation']");
        if (nav) {
          var links = nav.querySelectorAll("a[href*='udm=50']");
          for (var n = 0; n < links.length; n++) hideAiTab(links[n]);
        }
      } catch(e3) {}
      forceUdm14();
      if (++intervalCount >= 10) clearInterval(interval);
    }, 500);
  } catch(e) {
    // Silent failure
  }
})();
true;
`;

// ─── DuckDuckGo AI hide script ────────────────────────────────────────────────
const DDG_AI_HIDE_SCRIPT = `
(function() {
  'use strict';
  try {
    if (!document.getElementById('hwb-ddg-ai-hide')) {
      var s = document.createElement('style');
      s.id = 'hwb-ddg-ai-hide';
      s.textContent = ${JSON.stringify(DDG_AI_SELECTORS + "{ display:none!important; }")};
      (document.head || document.documentElement).appendChild(s);
    }

    function hideDDGAi(root) {
      if (!root || !root.querySelectorAll) return;
      try {
        // AI answer blocks
        var els = root.querySelectorAll('.dg-api-result,.zci,.zci-wrapper,.answer,.ia-module');
        for (var i = 0; i < els.length; i++) {
          els[i].style.setProperty('display', 'none', 'important');
        }
        // AI Chat nav button — find links pointing to /chat and hide them + parent nav item
        var chatLinks = root.querySelectorAll('a[href="/chat"],a[href*="duckduckgo.com/chat"],[data-testid="duckbar-ai-chat"]');
        for (var j = 0; j < chatLinks.length; j++) {
          var lnk = chatLinks[j];
          lnk.style.setProperty('display', 'none', 'important');
          if (lnk.parentElement) lnk.parentElement.style.setProperty('display', 'none', 'important');
        }
      } catch(e) {}
    }

    hideDDGAi(document.body);

    if (window.MutationObserver && !window.__hwb_ddg_obs) {
      window.__hwb_ddg_obs = true;
      var t;
      new MutationObserver(function(ms) {
        clearTimeout(t);
        t = setTimeout(function() {
          ms.forEach(function(m) {
            m.addedNodes.forEach(function(n) { if (n.nodeType === 1) hideDDGAi(n); });
          });
        }, 200);
      }).observe(document.body, { childList: true, subtree: true });
    }

    // Delayed second pass for late-rendered AI elements
    if (!window.__hwb_ddg_delayed) {
      window.__hwb_ddg_delayed = true;
      setTimeout(function() { try { hideDDGAi(document.body); } catch(e) {} }, 1500);
    }

    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(
      JSON.stringify({ type: 'ai_hide', ok: true })
    );
  } catch(e) {
    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(
      JSON.stringify({ type: 'ai_hide', ok: false })
    );
  }
})();
true;
`;

// ─── Brave Search AI hide script ─────────────────────────────────────────────
const BRAVE_AI_HIDE_SCRIPT = `
(function() {
  'use strict';
  try {
    if (!document.getElementById('hwb-brave-ai-hide')) {
      var s = document.createElement('style');
      s.id = 'hwb-brave-ai-hide';
      s.textContent = ${JSON.stringify(BRAVE_AI_SELECTORS + "{ display:none!important; }")};
      (document.head || document.documentElement).appendChild(s);
    }

    function hideBraveAi(root) {
      if (!root || !root.querySelectorAll) return;
      try {
        // AI Summary blocks
        var els = root.querySelectorAll('#summarizer,.answer-summary,[data-type="summarizer"],.ai-answer,.summarizer-answer');
        for (var i = 0; i < els.length; i++) {
          els[i].style.setProperty('display', 'none', 'important');
        }
        // Leo AI button and sidebar — hide by ID, class, and aria-label
        var leoEls = root.querySelectorAll(
          '#show-leo-button,#leo-sidebar,#leo-panel,#leo-main,.show-leo-button,' +
          'button[aria-label*="Leo"],button[title*="Leo"],[data-testid="leo-button"]'
        );
        for (var j = 0; j < leoEls.length; j++) {
          leoEls[j].style.setProperty('display', 'none', 'important');
        }
      } catch(e) {}
    }

    hideBraveAi(document.body);

    if (window.MutationObserver && !window.__hwb_brave_obs) {
      window.__hwb_brave_obs = true;
      var t;
      new MutationObserver(function(ms) {
        clearTimeout(t);
        t = setTimeout(function() {
          ms.forEach(function(m) {
            m.addedNodes.forEach(function(n) { if (n.nodeType === 1) hideBraveAi(n); });
          });
        }, 200);
      }).observe(document.body, { childList: true, subtree: true });
    }

    // Delayed second pass for late-rendered Leo/Summary elements
    if (!window.__hwb_brave_delayed) {
      window.__hwb_brave_delayed = true;
      setTimeout(function() { try { hideBraveAi(document.body); } catch(e) {} }, 1500);
    }

    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(
      JSON.stringify({ type: 'ai_hide', ok: true })
    );
  } catch(e) {
    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(
      JSON.stringify({ type: 'ai_hide', ok: false })
    );
  }
})();
true;
`;

// ─── Dark mode scripts ────────────────────────────────────────────────────────
// Uses CSS invert+hue-rotate, re-inverts images/video so they look normal.
// The style tag persists but SPAs may wipe head; the script checks and re-injects.
const DARK_MODE_ENTER_SCRIPT = `(function(){
  try {
    if (!document.getElementById('hwb-dark-filter')) {
      var s = document.createElement('style');
      s.id = 'hwb-dark-filter';
      s.textContent = 'html{filter:invert(1) hue-rotate(180deg)!important;background:#000!important;}' +
        'img,video,canvas,picture,svg,iframe,embed{filter:invert(1) hue-rotate(180deg)!important;}' +
        '[style*="background-image"]{filter:invert(1) hue-rotate(180deg)!important;}';
      (document.head || document.documentElement).appendChild(s);
    }
  } catch(e) {}
})();true;`;

const DARK_MODE_EXIT_SCRIPT = `(function(){try{var s=document.getElementById('hwb-dark-filter');if(s)s.remove();}catch(e){}})();true;`;

// Re-inject dark mode after SPA navigation (check if style tag got removed)
const DARK_MODE_RECHECK_SCRIPT = `(function(){
  try {
    if (!document.getElementById('hwb-dark-filter')) {
      var s = document.createElement('style');
      s.id = 'hwb-dark-filter';
      s.textContent = 'html{filter:invert(1) hue-rotate(180deg)!important;background:#000!important;}' +
        'img,video,canvas,picture,svg,iframe,embed{filter:invert(1) hue-rotate(180deg)!important;}' +
        '[style*="background-image"]{filter:invert(1) hue-rotate(180deg)!important;}';
      (document.head || document.documentElement).appendChild(s);
    }
  } catch(e) {}
})();true;`;

// ─── Text selection script ────────────────────────────────────────────────────
const TEXT_SELECTION_SCRIPT = `(function(){
  if(window.__hwb_sel_init)return;
  window.__hwb_sel_init=true;
  var t;
  document.addEventListener('selectionchange',function(){
    clearTimeout(t);
    t=setTimeout(function(){
      try{
        var sel=window.getSelection();
        var text=sel?sel.toString().trim():'';
        if(text.length>0&&text.length<2000){
          window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:'selection',text:text}));
        } else if(!text||text.length===0){
          window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:'selection',text:''}));
        }
      }catch(e){}
    },450);
  });
})();true;`;

// ─── YouTube AI element selectors ────────────────────────────────────────────
const YOUTUBE_AI_SELECTORS = [
  "#clarify-box",
  "ytd-rich-section-renderer",
  "[target-id='engagement-panel-summarizer']",
  "#engagement-panel-summarizer",
  "ytd-rich-metadata-renderer",
  "[class*='ai-chip']",
  "[aria-label*='AI']",
].join(",");

// ─── YouTube AI hide script ───────────────────────────────────────────────────
const YOUTUBE_AI_HIDE_SCRIPT = `
(function() {
  'use strict';
  try {
    if (!document.getElementById('hwb-yt-ai-hide')) {
      var s = document.createElement('style');
      s.id = 'hwb-yt-ai-hide';
      s.textContent = ${JSON.stringify(YOUTUBE_AI_SELECTORS + "{ display:none!important; }")};
      (document.head || document.documentElement).appendChild(s);
    }

    function hideYtAi(root) {
      if (!root || !root.querySelectorAll) return;
      try {
        var els = root.querySelectorAll('#clarify-box,[target-id="engagement-panel-summarizer"],ytd-rich-section-renderer');
        for (var i = 0; i < els.length; i++) {
          els[i].style.setProperty('display', 'none', 'important');
        }
      } catch(e) {}
    }

    hideYtAi(document.body);

    if (window.MutationObserver && !window.__hwb_yt_obs) {
      window.__hwb_yt_obs = true;
      var t;
      new MutationObserver(function(ms) {
        clearTimeout(t);
        t = setTimeout(function() {
          ms.forEach(function(m) {
            m.addedNodes.forEach(function(n) { if (n.nodeType === 1) hideYtAi(n); });
          });
        }, 300);
      }).observe(document.body, { childList: true, subtree: true });
    }

    if (!window.__hwb_yt_delayed) {
      window.__hwb_yt_delayed = true;
      setTimeout(function() { try { hideYtAi(document.body); } catch(e) {} }, 2000);
    }
  } catch(e) {}
})();
true;
`;


// ─── Scroll position tracking script ─────────────────────────────────────────
// Posts {type:'scrolltop',atTop:bool} when scroll crosses the top boundary.
const SCROLL_TRACK_SCRIPT = `(function(){
  if(window.__hwb_scroll_track)return;
  window.__hwb_scroll_track=true;
  function report(atTop){
    try{window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:'scrolltop',atTop:atTop}));}catch(e){}
  }
  var lastAtTop=window.scrollY<=8;
  report(lastAtTop);
  window.addEventListener('scroll',function(){
    var now=window.scrollY<=8;
    if(now!==lastAtTop){lastAtTop=now;report(now);}
  },{passive:true});
})();true;`;

// ─── Pull-to-refresh gesture detection script ─────────────────────────────────
// Detects deliberate downward pull at the top of the page.
// Sends {type:'pull',dy:N}, {type:'pull_end'}, {type:'pull_cancel'} messages.
// Only activates when scrollY <= 2 and touch is moving downward.
const PULL_DETECT_SCRIPT = `(function(){
  if(window.__hwb_pull_init)return;
  window.__hwb_pull_init=true;
  var startY=0,lastDy=-1,tracking=false;
  function send(type,dy){
    try{window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:type,dy:dy||0}));}catch(e){}
  }
  document.addEventListener('touchstart',function(e){
    if(window.scrollY<=2&&e.touches.length===1){
      startY=e.touches[0].clientY;lastDy=-1;tracking=true;
    }else{tracking=false;}
  },{passive:true});
  document.addEventListener('touchmove',function(e){
    if(!tracking||e.touches.length!==1)return;
    if(window.scrollY>2){tracking=false;send('pull_cancel',0);return;}
    var dy=e.touches[0].clientY-startY;
    if(dy<=0){tracking=false;send('pull_cancel',0);return;}
    if(Math.abs(dy-lastDy)>=3){lastDy=dy;send('pull',dy);}
  },{passive:true});
  document.addEventListener('touchend',function(){
    if(tracking){tracking=false;send('pull_end',0);}
  },{passive:true});
  document.addEventListener('touchcancel',function(){
    if(tracking){tracking=false;send('pull_cancel',0);}
  },{passive:true});
})();true;`;

// ─── Popup blocker script ─────────────────────────────────────────────────────
// Blocks window.open() popups — the primary source of popup ads.
const POPUP_BLOCK_SCRIPT = `(function(){
  if(window.__hwb_popup_init)return;
  window.__hwb_popup_init=true;
  window.open=function(){
    try{window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:'popup_blocked'}));}catch(e){}
    return null;
  };
})();true;`;

// ─── Download link detection script ──────────────────────────────────────────
// Intercepts clicks on <a download> links and known file-type links.
// Anchors that are part of media playback UI (inside <video>/<audio>/<picture>)
// are left alone — intercepting them breaks inline media pages and players.
const DOWNLOAD_DETECT_SCRIPT = `(function(){
  if(window.__hwb_dl_init)return;
  window.__hwb_dl_init=true;
  var exts=['.pdf','.zip','.apk','.ipa','.mp3','.mp4','.avi','.mov','.mkv','.doc','.docx','.xls','.xlsx','.ppt','.pptx','.csv','.rar','.7z','.tar','.gz','.epub','.wav','.ogg','.flac','.exe','.dmg','.deb'];
  document.addEventListener('click',function(e){
    var el=e.target;
    for(var i=0;i<8&&el;i++){
      if(el.tagName==='A'){
        var href=el.href||'';
        if(!href)break;
        if(el.closest&&el.closest('video,audio,picture'))break;
        var dl=el.getAttribute('download')||'';
        var lower=href.toLowerCase().split('?')[0];
        if(dl||exts.some(function(x){return lower.endsWith(x);})){
          e.preventDefault();
          e.stopPropagation();
          try{window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:'download',url:href,filename:dl||''}));}catch(err){}
        }
        break;
      }
      el=el.parentElement;
    }
  },true);
})();true;`;

// ─── Long-press context menu script ───────────────────────────────────────────
// A 500ms hold on a link or image posts {type:'context',kind,url} so the app
// can show a context menu. Long-press on text is left to the native text
// selection flow (SelectionSheet). Media elements keep native behavior.
const LONG_PRESS_SCRIPT = `(function(){
  if(window.__hwb_lp_init)return;
  window.__hwb_lp_init=true;
  var HOLD_MS=500;
  var t=null,x=0,y=0,active=false;
  function cancel(){
    active=false;
    if(t){clearTimeout(t);t=null;}
  }
  document.addEventListener('touchstart',function(e){
    if(e.touches.length!==1)return;
    cancel();
    active=true;
    var touch=e.touches[0];
    x=touch.clientX;y=touch.clientY;
    t=setTimeout(function(){
      t=null;
      if(!active)return;
      active=false;
      var el=document.elementFromPoint(x,y);
      for(var i=0;i<8&&el;i++){
        if(el.tagName==='VIDEO'||el.tagName==='AUDIO'||el.tagName==='CANVAS'||el.tagName==='PICTURE')break;
        if(el.tagName==='A'||el.tagName==='IMG'){
          var url=el.tagName==='IMG'?(el.currentSrc||el.src||''):(el.href||'');
          if(url){
            try{window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:'context',kind:el.tagName==='IMG'?'image':'link',url:url}));}catch(err){}
            try{var s=window.getSelection();if(s&&s.removeAllRanges)s.removeAllRanges();}catch(err2){}
          }
          break;
        }
        el=el.parentElement;
      }
    },HOLD_MS);
  },{passive:true});
  document.addEventListener('touchmove',function(e){
    if(!active||e.touches.length!==1)return;
    var touch=e.touches[0];
    if(Math.abs(touch.clientX-x)>12||Math.abs(touch.clientY-y)>12)cancel();
  },{passive:true});
  document.addEventListener('touchend',cancel);
  document.addEventListener('touchcancel',cancel);
})();true;`;

// ─── Download URL helpers ─────────────────────────────────────────────────────
const DOWNLOAD_EXTENSIONS = [
  "pdf","zip","apk","ipa","mp3","mp4","avi","mov","mkv",
  "doc","docx","xls","xlsx","ppt","pptx","csv",
  "rar","7z","tar","gz","bz2","epub","wav","ogg","flac",
  "exe","dmg","deb","rpm","msi",
];

function isDownloadUrl(url: string): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase().split("?")[0];
    return DOWNLOAD_EXTENSIONS.some((ext) => pathname.endsWith("." + ext));
  } catch {
    return false;
  }
}

function getFilenameFromUrl(url: string): string {
  try {
    const pathname = decodeURIComponent(new URL(url).pathname);
    const parts = pathname.split("/").filter(Boolean);
    return parts[parts.length - 1] || "download";
  } catch {
    return "download";
  }
}

// ─── URL classifiers ──────────────────────────────────────────────────────────
function isGoogleSearch(url: string): boolean {
  return /^https?:\/\/(?:www\.)?google\.[a-z.]+\/search/i.test(url);
}

function isDDGSearch(url: string): boolean {
  // html.duckduckgo.com/html/?q=… is the server-rendered SERP buildSearchUrl
  // produces now; the SPA forms are kept so existing history still matches.
  return /^https?:\/\/(?:noai\.|html\.|www\.)?duckduckgo\.com\/(?:html\/)?\?/i.test(url);
}

function isBraveSearch(url: string): boolean {
  return /^https?:\/\/search\.brave\.com\/search/i.test(url);
}

function isYouTube(url: string): boolean {
  return /^https?:\/\/(?:www\.)?youtube\.com/i.test(url);
}

function isSensitivePage(url: string): boolean {
  return /accounts\.google\.|pay\.google\.|checkout\.|\/login|\/signin|\/password|\/auth/i.test(url);
}

// ─── Private (incognito) session isolation script ────────────────────────────
// PROBLEM: WebView storage is shared by the whole app. Google persists the last
// query in localStorage ("sb_wiz.pq", "sb_wiz.zpc.gws-wiz-serp."), so a private
// search showed up in the normal search box and vice versa. Skipping our own
// history array was never enough.
//
// WHY NOT the \`incognito\` WebView prop: on Android it calls
// CookieManager.getInstance().removeAllCookies(null) — a PROCESS-WIDE wipe, not
// a per-WebView one (react-native-webview issue #3988). Turning it on for one
// private tab would silently log the user out of every normal tab. It also
// cannot be undone for the normal WebView without a restart.
//
// WHAT THIS DOES instead: for the lifetime of a private WebView, replace the
// page's own Storage APIs with throwaway in-memory copies. Private browsing can
// then neither read data left by normal mode nor leave anything behind for it,
// while pages still behave normally inside the private session.
//   - localStorage / sessionStorage start empty and persist nothing
//   - writes and reads work normally *within* the page (no throw, so sites that
//     round-trip a value keep working), including bracket access, Object.keys(),
//     for..in, \`in\`, delete and Storage.prototype calls
//   - indexedDB open() fails with a real SecurityError request, so libraries
//     that probe for it take their existing fallback path
//   - document.cookie is a per-document in-memory jar: CSRF tokens set and read
//     back in JS still work, but normal-mode cookies are never visible and
//     nothing written here survives the document
//   - the Cache API resolves to an empty cache instead of rejecting, which
//     avoids unhandled rejections in pages that probe for it
// The real data on disk is never touched: leaving private mode restores normal
// behaviour on the next WebView mount, and nothing has to be re-downloaded.
/**
 * Website geolocation gate.
 *
 * react-native-webview answers a page's location request by itself: if the app
 * holds ACCESS_FINE_LOCATION, RNCWebChromeClient calls back with `true`
 * immediately (a silent grant); if it does not, the OS dialog is raised from
 * inside the WebView with no explanation of who is asking. Neither is a
 * decision the user made for this site.
 *
 * This script replaces the two navigator.geolocation entry points with a
 * request the app answers:
 *   - nothing is granted silently;
 *   - the app shows "example.com wants your location" with Deny / Allow;
 *   - Deny answers the page with PERMISSION_DENIED (code 1), which pages handle
 *     normally, so browsing is never blocked.
 *
 * BrowserViewHandle.injectScript("window.__hwbGeoAnswer(id, allowed)") is the
 * reply. Until it arrives the call stays pending, exactly as a real browser's
 * prompt would.
 */
const GEOLOCATION_GATE_SCRIPT = `(function(){
  try {
    var g = navigator.geolocation;
    if (!g || typeof g.getCurrentPosition !== 'function') return;
    if (window.__hwbGeoGate) return;
    window.__hwbGeoGate = true;

    var origGet = g.getCurrentPosition.bind(g);
    var origWatch = g.watchPosition.bind(g);
    var pending = {};
    var seq = 0;

    function ask(kind, ok, err, opts) {
      var id = 'g' + (++seq);
      pending[id] = { kind: kind, ok: ok, err: err, opts: opts };
      try {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'geolocation',
          id: id,
          origin: String(location.origin || location.host || '')
        }));
      } catch (e) {
        delete pending[id];
        if (err) err({ code: 1, message: 'Permission denied' });
      }
    }

    g.getCurrentPosition = function (ok, err, opts) { ask('one', ok, err, opts); };
    g.watchPosition = function (ok, err, opts) { ask('watch', ok, err, opts); return seq; };

    window.__hwbGeoAnswer = function (id, allowed) {
      var p = pending[id];
      if (!p) return;
      delete pending[id];
      if (!allowed) {
        if (p.err) { try { p.err({ code: 1, message: 'User denied geolocation' }); } catch (e) {} }
        return;
      }
      try {
        if (p.kind === 'one') origGet(p.ok, p.err, p.opts);
        else origWatch(p.ok, p.err, p.opts);
      } catch (e) {
        if (p.err) { try { p.err({ code: 2, message: 'Position unavailable' }); } catch (e2) {} }
      }
    };
  } catch (e) {}
})();`;

const PRIVATE_SESSION_SCRIPT = `
(function() {
  'use strict';
  try {
    if (window.__hwb_private_shield) return;
    window.__hwb_private_shield = true;

    function noop() {}

    // ─── A drop-in storage that accepts writes and remembers nothing ───
    function makeFakeStorage() {
      var store = {};
      var api = {
        getItem: function(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
        setItem: function(k, v) { store[String(k)] = String(v); },
        removeItem: function(k) { delete store[String(k)]; },
        clear: function() { store = {}; },
        key: function(i) { var ks = Object.keys(store); return i >= 0 && i < ks.length ? ks[i] : null; },
      };
      // Real Storage exposes entries as own enumerable properties too, so a
      // page that does Object.keys(localStorage) or for..in must see stored
      // keys — not the method names of this shim. Proxy mirrors that.
      var shadow = {};
      // configurable:true is required — a Proxy's ownKeys trap may only omit
      // keys that the target itself could delete.
      var methodNames = ['getItem', 'setItem', 'removeItem', 'clear', 'key'];
      for (var mi = 0; mi < methodNames.length; mi++) {
        Object.defineProperty(shadow, methodNames[mi], {
          value: api[methodNames[mi]], configurable: true, enumerable: false, writable: true,
        });
      }
      Object.defineProperty(shadow, 'length', { get: function() { return Object.keys(store).length; }, configurable: true });

      if (typeof Proxy !== 'function') return shadow;

      return new Proxy(shadow, {
        get: function(target, prop) {
          if (prop === 'length') return Object.keys(store).length;
          if (prop === 'key') return api.key;
          if (prop === 'getItem') return api.getItem;
          if (prop === 'setItem') return api.setItem;
          if (prop === 'removeItem') return api.removeItem;
          if (prop === 'clear') return api.clear;
          if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(store, prop)) return store[prop];
          return target[prop];
        },
        set: function(target, prop, value) {
          if (typeof prop === 'string') store[prop] = String(value);
          return true;
        },
        has: function(target, prop) {
          return typeof prop === 'string' && Object.prototype.hasOwnProperty.call(store, prop);
        },
        deleteProperty: function(target, prop) {
          if (typeof prop === 'string') delete store[prop];
          return true;
        },
        ownKeys: function() { return Object.keys(store); },
        getOwnPropertyDescriptor: function(target, prop) {
          if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(store, prop)) {
            return { value: store[prop], enumerable: true, configurable: true, writable: true };
          }
          return undefined;
        },
      });
    }

    var fake = makeFakeStorage();
    var fakeSession = makeFakeStorage();

    // ─── Neutralise the prototype first, so every access path is covered ───
    try {
      var SP = window.Storage && window.Storage.prototype;
      if (SP) {
        SP.getItem = function() { return null; };
        SP.setItem = noop;
        SP.removeItem = noop;
        SP.clear = noop;
        SP.key = function() { return null; };
        try {
          Object.defineProperty(SP, 'length', { get: function() { return 0; }, configurable: true });
        } catch (e) {}
      }
    } catch (e) {}

    // ─── Replace the accessors so localStorage/sessionStorage are the fake ───
    try {
      Object.defineProperty(window, 'localStorage', { get: function() { return fake; }, configurable: true });
    } catch (e) {}
    try {
      Object.defineProperty(window, 'sessionStorage', { get: function() { return fakeSession; }, configurable: true });
    } catch (e) {}

    // ─── indexedDB: fail like a real blocked request ───
    // Sites commonly attach listeners with addEventListener and check
    // readyState. A bare object with only .onerror looks broken and some
    // libraries throw on it, so this mimics an IDBRequest that errors out.
    try {
      if (window.indexedDB) {
        var makeFailedRequest = function(message) {
          var listeners = { error: [], success: [] };
          var fire = function(type) {
            var evt = { target: req, type: type };
            try {
              var direct = req['on' + type];
              if (typeof direct === 'function') direct.call(req, evt);
            } catch (e) {}
            var list = listeners[type] || [];
            for (var i = 0; i < list.length; i++) {
              try { list[i].call(req, evt); } catch (e) {}
            }
          };
          var req = { onerror: null, onsuccess: null, onblocked: null, onupgradeneeded: null, error: null, result: null, readyState: 'pending' };
          req.addEventListener = function(type, fn) {
            if (!listeners[type]) listeners[type] = [];
            listeners[type].push(fn);
          };
          req.removeEventListener = function(type, fn) {
            var list = listeners[type] || [];
            var at = list.indexOf(fn);
            if (at !== -1) list.splice(at, 1);
          };
          setTimeout(function() {
            req.readyState = 'done';
            try {
              req.error = (typeof DOMException === 'function')
                ? new DOMException(message, 'SecurityError')
                : { name: 'SecurityError', message: message };
            } catch (e) {
              req.error = { name: 'SecurityError', message: message };
            }
            fire('error');
          }, 0);
          return req;
        };
        window.indexedDB.open = function() {
          return makeFailedRequest('IndexedDB is unavailable in private mode.');
        };
        window.indexedDB.deleteDatabase = function() {
          var listeners = { success: [], error: [] };
          var req = { onerror: null, onsuccess: null, error: null, readyState: 'pending' };
          req.addEventListener = function(type, fn) {
            if (!listeners[type]) listeners[type] = [];
            listeners[type].push(fn);
          };
          req.removeEventListener = function(type, fn) {
            var list = listeners[type] || [];
            var at = list.indexOf(fn);
            if (at !== -1) list.splice(at, 1);
          };
          setTimeout(function() {
            req.readyState = 'done';
            var evt = { target: req, type: 'success' };
            try { if (typeof req.onsuccess === 'function') req.onsuccess(evt); } catch (e) {}
            var list = listeners.success || [];
            for (var i = 0; i < list.length; i++) {
              try { list[i].call(req, evt); } catch (e) {}
            }
          }, 0);
          return req;
        };
      }
    } catch (e) {}

    // ─── Cookies: private, in-memory jar ───
    // The WebView cookie jar is shared app-wide, so a private page must not see
    // cookies left by normal mode, and must not write any back. Returning ''
    // for every read would break CSRF/session flows that set a cookie in JS and
    // read it back, so this keeps a throwaway jar: reads and writes behave
    // normally *within the page*, and nothing survives the document.
    // Request headers still carry the real WebView jar, so pages keep loading;
    // JS simply cannot observe normal-mode identity.
    try {
      var cookieDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
      if (cookieDesc && cookieDesc.get && cookieDesc.set) {
        var jar = {};
        Object.defineProperty(document, 'cookie', {
          get: function() {
            var parts = [];
            for (var k in jar) {
              if (Object.prototype.hasOwnProperty.call(jar, k)) parts.push(k + '=' + jar[k]);
            }
            return parts.join('; ');
          },
          set: function(raw) {
            try {
              var str = String(raw);
              var first = str.split(';')[0];
              var eq = first.indexOf('=');
              if (eq < 1) return;
              var name = first.slice(0, eq).trim();
              var value = first.slice(eq + 1).trim();
              if (!name) return;
              // Expiry in the past, or Max-Age<=0, means "delete".
              var dead = /;\s*max-age\s*=\s*0+\s*(;|$)/i.test(str) ||
                         /;\s*max-age\s*=\s*-/i.test(str);
              if (!dead) {
                var exp = /;\s*expires\s*=\s*([^;]+)/i.exec(str);
                if (exp) {
                  var when = Date.parse(exp[1]);
                  if (!isNaN(when) && when <= Date.now()) dead = true;
                }
              }
              if (dead) { delete jar[name]; } else { jar[name] = value; }
            } catch (e) {}
          },
          configurable: true,
        });
      }
    } catch (e) {}

    // ─── caches API: resolve to an empty, harmless cache ───
    // Rejecting would surface as unhandled promise rejections inside pages that
    // probe for it, so this hands back an empty cache instead of an error.
    try {
      if (window.caches) {
        var emptyCache = {
          match: function() { return Promise.resolve(undefined); },
          matchAll: function() { return Promise.resolve([]); },
          put: function() { return Promise.resolve(); },
          add: function() { return Promise.resolve(); },
          addAll: function() { return Promise.resolve(); },
          delete: function() { return Promise.resolve(false); },
          keys: function() { return Promise.resolve([]); },
        };
        window.caches.open = function() { return Promise.resolve(emptyCache); };
        window.caches.match = function() { return Promise.resolve(undefined); };
        window.caches.keys = function() { return Promise.resolve([]); };
        window.caches.delete = function() { return Promise.resolve(false); };
      }
    } catch (e) {}
  } catch (e) {}
})();
true;
`;

// ─── BrowserView component ────────────────────────────────────────────────────
export const BrowserView = forwardRef<BrowserViewHandle, Props>((props, ref) => {
  const {
    url,
    forceDarkMode,
    onUrlChange,
    onTitleChange,
    onTextSelection,
    onScrollAtTop,
    onPullGesture,
    onPopupBlocked,
    onDownloadRequest,
    onContextRequest,
    onPermissionRequest,
    onGeolocationRequest,
    popupBlockEnabled,
    customUserAgent,
    firewallCheck,
    extraInjectedJS,
    isPrivate,
    onLoadStart,
    onLoadEnd,
    onLoadProgress,
    onCanGoBack,
    onCanGoForward,
    onNavigationRequest,
    onBraveBlocked,
    onError,
    onAiHideResult,
  } = props;

  // react-native-webview 14 declares `class WebView<P = undefined>` so the
  // default props resolve to `WebViewProps & undefined` = never. Supplying the
  // `{}` type argument restores the v13 default and real prop typing.
  const webViewRef = useRef<WebView<{}>>(null);
  const popupBlockEnabledRef = useRef(popupBlockEnabled);
  popupBlockEnabledRef.current = popupBlockEnabled;
  const firewallCheckRef = useRef(firewallCheck);
  firewallCheckRef.current = firewallCheck;
  const extraInjectedJSRef = useRef(extraInjectedJS);
  extraInjectedJSRef.current = extraInjectedJS;
  const [hasError, setHasError] = useState(false);
  const [errorInfo, setErrorInfo] = useState<BrowserError | null>(null);
  // The URI actually handed to the WebView. Kept separate from the `url` prop
  // because the prop also echoes navigations the WebView started itself.
  const [sourceUri, setSourceUri] = useState(url);
  const currentUrlRef = useRef(url);
  const prevSourceUrlRef = useRef(url);
  const forceDarkModeRef = useRef(forceDarkMode);
  forceDarkModeRef.current = forceDarkMode;
  const isPrivateRef = useRef(isPrivate);
  isPrivateRef.current = isPrivate;
  // The URL whose load failed. A failed navigation still reaches onPageFinished
  // on Android, so the error screen must be cleared on success, not on load end.
  const failedUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (prevSourceUrlRef.current !== url) {
      prevSourceUrlRef.current = url;
      failedUrlRef.current = null;
      setHasError(false);
      setErrorInfo(null);
    }
  }, [url]);

  // Point the WebView at a URL only when the URL came from OUTSIDE the WebView
  // (address bar, tab switch, udm correction, "Try again").
  //
  // `url` is also updated from onNavigationStateChange, which fires on
  // onPageStarted — before the navigation commits. WebView.getUrl() still
  // returns the PREVIOUS page at that moment, so react-native-webview's
  // `previousUrl == url` guard in loadSource() does not match and it issues a
  // second loadUrl() that cancels the navigation already in flight. App-started
  // navigations are unaffected (nothing is in flight when the prop changes),
  // which is why only WebView-started ones broke: Google's "More search results"
  // pagination, and result links.
  useEffect(() => {
    if (shouldApplySource(url, currentUrlRef.current)) setSourceUri(url);
  }, [url]);

  // Re-apply / lift the private shield when the flag flips on the SAME mounted
  // WebView. injectedJavaScriptBeforeContentLoaded only runs for a fresh
  // document, so toggling private mode without navigating would otherwise leave
  // the page shielded while the UI says "Normal", or unshielded while the UI
  // says "Private". A reload is the only reliable way to change the document's
  // starting state in either direction.
  const prevPrivateRef = useRef(isPrivate);
  useEffect(() => {
    if (prevPrivateRef.current === isPrivate) return;
    prevPrivateRef.current = isPrivate;
    if (isPrivate) {
      // Shield immediately (covers the reload window), then reload so the
      // document is shielded from its very first script — a live page may
      // already hold a reference to the real storage objects.
      try { webViewRef.current?.injectJavaScript(PRIVATE_SESSION_SCRIPT); } catch {}
      try { webViewRef.current?.reload(); } catch {}
    } else if (typeof webViewRef.current?.reload === "function") {
      // Leaving private mode: the shield cannot be undone in place, so reload
      // to get a clean document that runs without it.
      try { webViewRef.current.reload(); } catch {}
    }
  }, [isPrivate]);

  useImperativeHandle(ref, () => ({
    goBack: () => webViewRef.current?.goBack(),
    goForward: () => webViewRef.current?.goForward(),
    reload: () => {
      setHasError(false);
      setErrorInfo(null);
      webViewRef.current?.reload();
    },
    stopLoading: () => webViewRef.current?.stopLoading(),
    injectScript: (script: string) => {
      try { webViewRef.current?.injectJavaScript(script); } catch {}
    },
  }));

  function injectPageScripts(curUrl: string) {
    // Title
    webViewRef.current?.injectJavaScript(
      `try{window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:'title',title:document.title||''}))}catch(e){}; true;`
    );

    // AI hiding — run for the right engine / site
    if (!isSensitivePage(curUrl)) {
      if (isGoogleSearch(curUrl)) {
        webViewRef.current?.injectJavaScript(GOOGLE_AI_HIDE_SCRIPT);
      } else if (isDDGSearch(curUrl)) {
        webViewRef.current?.injectJavaScript(DDG_AI_HIDE_SCRIPT);
      } else if (isBraveSearch(curUrl)) {
        webViewRef.current?.injectJavaScript(BRAVE_AI_HIDE_SCRIPT);
      } else if (isYouTube(curUrl)) {
        webViewRef.current?.injectJavaScript(YOUTUBE_AI_HIDE_SCRIPT);
      }
    }

    // Dark mode — inject or recheck
    if (forceDarkModeRef.current) {
      webViewRef.current?.injectJavaScript(DARK_MODE_RECHECK_SCRIPT);
    }

    // Text selection listener
    webViewRef.current?.injectJavaScript(TEXT_SELECTION_SCRIPT);

    // Scroll position tracking
    webViewRef.current?.injectJavaScript(SCROLL_TRACK_SCRIPT);

    // Pull-to-refresh gesture detection
    webViewRef.current?.injectJavaScript(PULL_DETECT_SCRIPT);

    // Popup blocker
    if (popupBlockEnabledRef.current) {
      webViewRef.current?.injectJavaScript(POPUP_BLOCK_SCRIPT);
    }

    // Download link interception
    webViewRef.current?.injectJavaScript(DOWNLOAD_DETECT_SCRIPT);

    // Long-press context menu (links / images)
    webViewRef.current?.injectJavaScript(LONG_PRESS_SCRIPT);

    // Extension injected scripts (CSS/JS via ExtensionsContext)
    const extraJS = extraInjectedJSRef.current;
    if (extraJS) {
      webViewRef.current?.injectJavaScript(extraJS);
    }
  }

function handleNavChange(state: WebViewNavigation) {
    
    currentUrlRef.current = state.url;

    // Navigating somewhere else clears the error for the page that failed.
    // Reloading the same URL does not: the error stays until a load succeeds.
    if (failedUrlRef.current && state.url && state.url !== failedUrlRef.current) {
      failedUrlRef.current = null;
      setHasError(false);
      setErrorInfo(null);
    }

    if (state.url) onUrlChange?.(state.url);
    onCanGoBack?.(state.canGoBack);
    onCanGoForward?.(state.canGoForward);

    // Re-inject AI hide script immediately on SPA navigation (before full load fires)
    // This keeps the history.pushState override alive when Google navigates internally
    if (state.url && isGoogleSearch(state.url) && !isSensitivePage(state.url)) {
      webViewRef.current?.injectJavaScript(GOOGLE_AI_HIDE_SCRIPT);
    }

    // Keep the private shield alive across same-document navigations. The
    // injected-before-content pass only covers the initial document; a client
    // router can replace the globals later in the session.
    if (isPrivateRef.current) {
      webViewRef.current?.injectJavaScript(PRIVATE_SESSION_SCRIPT);
    }

    // Re-inject dark mode immediately on SPA navigation (before full load fires)
    // This keeps dark mode alive when Google/DDG navigate internally
    if (forceDarkModeRef.current && state.url) {
      webViewRef.current?.injectJavaScript(DARK_MODE_RECHECK_SCRIPT);
    }
  }

  function handleLoad() {
    // onPageFinished also fires for a failed navigation on Android. Clearing the
    // error here unconditionally hid our error screen and exposed the WebView's
    // own one, which prints the raw event fields ("Domain: undefined").
    if (!failedUrlRef.current) setHasError(false);
    onLoadEnd?.();
    injectPageScripts(currentUrlRef.current);
  }

  function handleMessage(event: any) {
    try {
      const data = JSON.parse(event.nativeEvent.data);
      if (__DEV__ && ["download", "popup_blocked", "context"].includes(data.type)) {
        console.log(`[WEBVIEW-MSG] type: ${data.type} url: ${String(data.url ?? "")}`);
      }
      if (data.type === "geolocation") {
        // The page asked for its location (see GEOLOCATION_GATE_SCRIPT). The
        // app asks the user; nothing is granted here.
        onGeolocationRequest?.({ id: String(data.id ?? ""), origin: String(data.origin ?? "") });
      } else if (data.type === "ai_hide") {
        onAiHideResult?.(Boolean(data.ok));
      } else if (data.type === "title" && data.title) {
        onTitleChange?.(String(data.title));
      } else if (data.type === "selection") {
        onTextSelection?.(String(data.text ?? ""));
      } else if (data.type === "scrolltop") {
        onScrollAtTop?.(Boolean(data.atTop));
      } else if (data.type === "pull" || data.type === "pull_end" || data.type === "pull_cancel") {
        onPullGesture?.(String(data.type), Number(data.dy || 0));
      } else if (data.type === "popup_blocked") {
        onPopupBlocked?.();
      } else if (data.type === "download") {
        const dlUrl = String(data.url ?? "");
        const dlFilename = String(data.filename ?? "");
        if (dlUrl) onDownloadRequest?.(dlUrl, dlFilename);
      } else if (data.type === "context") {
        const ctxUrl = String(data.url ?? "");
        if (ctxUrl) onContextRequest?.({ kind: data.kind === "image" ? "image" : "link", url: ctxUrl });
      }
    } catch {}
  }

  function handleShouldStartLoad(req: any): boolean {
    const reqUrl = req.url ?? "";
    
    const lower = reqUrl.toLowerCase();

    // Block dangerous schemes
    for (const scheme of BLOCKED_SCHEMES) {
      if (lower.startsWith(scheme)) return false;
    }

    // NexusShield firewall check
    if (firewallCheckRef.current?.(reqUrl)) return false;

    // Intercept download URLs — hand off to download manager
    if (isDownloadUrl(reqUrl)) {
      onDownloadRequest?.(reqUrl, getFilenameFromUrl(reqUrl));
      return false;
    }

    if (isGoogleSearch(reqUrl)) {
      // If AI Mode (udm=50) is present, force Web Mode (udm=14).
      // Explicit vertical modes (udm=2 Images, tbm=...) and the default
      // "All" tab (no udm param) must be allowed through — that is how
      // Google's tab bar behaves in a real browser.
      if (reqUrl.includes("udm=50")) {
        const corrected = reqUrl.replace(/udm=50/g, "udm=14");
        onNavigationRequest?.(corrected);
        return false;
      }
    }

    if (isBraveSearchHost(reqUrl)) {
      // Brave Search is withdrawn for this release: the endpoint answers this
      // client with an HTTP 429 CAPTCHA, so the page would never render.
      // Refuse the navigation and let the app explain. Every other brave.com
      // host is ordinary browsing and is left alone.
      if (!BRAVE_SEARCH_AVAILABLE) {
        onBraveBlocked?.(reqUrl);
        return false;
      }
      // Kept for the restoration. Brave only stays AI-free while summary=0 is
      // on the URL; its own in-SERP links drop it (see withBraveSummaryOff).
      // Corrected the same way udm=50 is corrected on Google, and only when
      // there is something to load the corrected URL into.
      const braveUrl = withBraveSummaryOff(reqUrl);
      if (braveUrl && onNavigationRequest) {
        onNavigationRequest(braveUrl);
        return false;
      }
    }

    return true;
  }

  function handleError(event: any) {
    // react-native-webview draws its own error page when a load fails —
    // "Error loading page / Domain: undefined / Error Code: -2". preventDefault
    // suppresses that: this component owns the error UI, and keeping the
    // WebView mounted is what lets "Try again" reload it.
    event?.preventDefault?.();
    const code = event.nativeEvent?.code ?? -1;
    const statusCode = event.nativeEvent?.statusCode;
    const description = String(event.nativeEvent?.description ?? "");
    const errUrl = event.nativeEvent?.url ?? url;
    // An aborted load is not a failure. Android reports a navigation cancelled by
    // a newer load as ERROR_UNKNOWN (-1) with "net::ERR_ABORTED" in the
    // description, not as the iOS-style -3, so matching the code alone let
    // aborts through and replaced a perfectly good page with the error screen.
    const isAbort = isBenignNavigationAbort({ code, description });
    if (__DEV__) {
      // Code and status only: the failing URL is never logged, so a dev build
      // cannot record a search query or a browsed page.
      console.log(
        `[WEBVIEW-ERROR] code: ${code} status: ${statusCode ?? "-"}` +
          (isAbort ? " (aborted, ignored)" : "")
      );
    }
    if (isAbort) {
      onLoadEnd?.();
      return;
    }
    const err: BrowserError = {
      description:
        description || (statusCode ? `The page returned HTTP ${statusCode}` : "Failed to load page"),
      code,
      url: errUrl,
    };
    failedUrlRef.current = errUrl;
    setHasError(true);
    setErrorInfo(err);
    onLoadEnd?.();
    onError?.(err);
  }

  // The WebView stays mounted underneath the error screen. The previous version
  // returned early, which unmounted the live WebView: "Try again" then called
  // reload() on a null ref, so the retry did nothing at all.
  return (
    <View style={styles.container}>
      <WebView<{}>
        ref={webViewRef}
        source={{ uri: sourceUri }}
        // Diagnostic-only: WebView DevTools. Gated on an env var that is set ONLY in
        // the `diagnostic` EAS profile, so production builds compile this to `false`
        // and never expose DevTools. Remove this line to drop the capability.
        webviewDebuggingEnabled={process.env.EXPO_PUBLIC_NAV_TRACE === "1"}
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        injectedJavaScriptBeforeContentLoaded={
          // Private shield goes first and unconditionally: it must be in place
          // before the page's own scripts touch storage. It is NOT part of the
          // frozen AI region.
          (isPrivate ? PRIVATE_SESSION_SCRIPT : "") +
          (isGoogleSearch(url) && !isSensitivePage(url) ? GOOGLE_AI_HIDE_SCRIPT : "") +
          // Last, and always: a page must never reach the raw geolocation API
          // before the gate that asks the user.
          GEOLOCATION_GATE_SCRIPT
        }
        onNavigationStateChange={handleNavChange}
        onLoadStart={onLoadStart}
        onLoad={handleLoad}
        onLoadProgress={({ nativeEvent }) => onLoadProgress?.(nativeEvent.progress)}
        onError={handleError}
        onHttpError={(event) => {
          // HTTP status errors (403/429 challenge pages, consent interstitials,
          // 404s) are still renderable pages — replacing them with the error
          // screen destroyed Google anti-bot challenges and consent pages.
          // The native error UI is reserved for genuine network failures (onError).
          if (__DEV__) {
            // Status only: never the URL (see the note in handleError).
            console.log(`[WEBVIEW-HTTP] status: ${event.nativeEvent.statusCode}`);
          }
        }}
        onShouldStartLoadWithRequest={handleShouldStartLoad}
        onMessage={handleMessage}
        // @ts-expect-error — onPermissionRequest exists on Android WebView but is absent from community types
        onPermissionRequest={(event: any) => {
          const ne = event.nativeEvent ?? {};
          onPermissionRequest?.({
            origin: ne.origin ?? "unknown",
            resources: ne.resources ?? [],
            grant: () => { try { ne.grant?.(ne.resources ?? []); } catch {} },
            deny: () => { try { ne.deny?.(); } catch {} },
          });
        }}
        style={styles.webview}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        cacheEnabled={!isPrivate}
        cacheMode={isPrivate ? "LOAD_NO_CACHE" : "LOAD_DEFAULT"}
        nestedScrollEnabled
        overScrollMode="never"
        directionalLockEnabled
        userAgent={customUserAgent ?? "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"}
        androidLayerType="hardware"
        />

      {hasError && errorInfo && (
        <View style={[StyleSheet.absoluteFill, styles.error]}>
          <View style={styles.errorIcon}>
            <Feather name="wifi-off" size={36} color="#6B6B80" />
          </View>
          <Text style={styles.errorTitle}>Can't reach this page</Text>
          <Text style={styles.errorMsg} numberOfLines={4}>{errorInfo.description}</Text>
          <Text style={styles.errorUrl} numberOfLines={2}>{errorInfo.url}</Text>
          <Pressable
            style={({ pressed }) => [styles.retryBtn, { opacity: pressed ? 0.7 : 1 }]}
            onPress={() => {
              failedUrlRef.current = null;
              setHasError(false);
              setErrorInfo(null);
              webViewRef.current?.reload();
            }}
          >
            <Feather name="refresh-cw" size={13} color="#7B5CFF" />
            <Text style={styles.retryText}>Try again</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: { flex: 1 },
  webview: { flex: 1, backgroundColor: "#FFFFFF" },
  error: {
    flex: 1,
    backgroundColor: "#0A0A0F",
    alignItems: "center",
    justifyContent: "center",
    padding: 32,
    gap: 10,
  },
  errorIcon: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: "#14141F",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
  errorTitle: { color: "#EEEEFF", fontSize: 17, fontFamily: "Inter_600SemiBold", textAlign: "center" },
  errorMsg: { color: "#5A5A78", fontSize: 13, fontFamily: "Inter_400Regular", textAlign: "center", lineHeight: 19 },
  errorUrl: { color: "#7B5CFF", fontSize: 11, fontFamily: "Inter_400Regular", textAlign: "center" },
  retryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#14141F",
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 20,
    marginTop: 8,
  },
  retryText: { color: "#7B5CFF", fontSize: 13, fontFamily: "Inter_500Medium" },
});

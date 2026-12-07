#!/usr/bin/env python3
"""
ColdChainRelay — Real Playwright Live WebSocket End-to-End Verification Script.

Verifies against a real running ColdChainRelay Fastify + ConversationRelay WebSocket + SQLite server:
1. Zero console errors, zero uncaught page errors, zero failed HTTP/WS requests
2. Zero horizontal overflow at Desktop (1440x900) and Mobile (375x812)
3. Full interactive Voice AI + Barge-In + DTMF Safety Firewall workflow:
   - Dial Hotline (real /ws connection + setup frame)
   - Run 1. Barge-In Drill (real mid-stream interrupt + spoken-prefix reconciliation + Lot 408 excursion armed)
   - Confirm SQLite lot status STILL IN TRANSIT before DTMF PIN
   - Enter 4-digit DTMF keypad PIN (7-4-2-9) -> confirm SQLite lot transitions to BACKUP DISPATCHED,
     Incidents count = 1, SMS Receipts tab renders receipt, SHA-256 audit chain = VALID
4. Captures desktop & mobile verification screenshots to optional screenshot directory.
"""

import json
import os
import sys
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("COLDCHAIN_URL", "http://127.0.0.1:8798")
SHOT_DIR = os.environ.get("COLDCHAIN_SHOT_DIR", "")


def reset_server():
    req = urllib.request.Request(f"{BASE_URL}/api/reset", method="POST")
    with urllib.request.urlopen(req, timeout=5) as resp:
        assert resp.status == 200


def main():
    reset_server()
    console_errors = []
    page_errors = []
    failed_requests = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)

        # --- 1. Desktop 1440x900 Full Interactive WebSocket + Barge-In + DTMF Workflow ---
        desktop_ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = desktop_ctx.new_page()
        page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.on(
            "requestfailed",
            lambda req: failed_requests.append(f"{req.url}: {req.failure}")
            if "fonts.googleapis.com" not in req.url and "fonts.gstatic.com" not in req.url
            else None,
        )

        page.goto(BASE_URL, wait_until="networkidle", timeout=15000)
        page.wait_for_selector("text=ColdChainRelay", timeout=5000)
        page.wait_for_selector("text=ONLINE", timeout=5000)

        desktop_overflow = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth")
        assert not desktop_overflow, "Desktop horizontal overflow detected!"

        # Dial Hotline -> opens live /ws ConversationRelay session
        page.get_by_role("button", name="Dial Hotline").click()
        page.wait_for_selector("text=Call active", timeout=5000)

        # Trigger live mid-stream Barge-In Drill!
        page.get_by_role("button", name="1. Barge-In Drill").click()

        # Wait until interrupted agent entry AND DTMF Gate Armed both appear
        page.wait_for_selector("text=Agent (interrupted)", timeout=8000)
        page.wait_for_selector("text=DTMF Gate Armed", timeout=8000)
        page.wait_for_selector("text=Voice-only write blocked.", timeout=5000)

        # Confirm LOT-SG-408 is STILL IN TRANSIT before DTMF PIN!
        lot408_row = page.locator("tr", has_text="LOT-SG-408")
        assert "IN TRANSIT" in lot408_row.inner_text(), f"Expected IN TRANSIT before PIN, got: {lot408_row.inner_text()}"

        # Punch 4-digit DTMF PIN (7-4-2-9) on physical keypad buttons!
        for digit in ["7", "4", "2", "9"]:
            page.get_by_role("button", name=f"DTMF {digit}", exact=True).click()
            page.wait_for_timeout(80)

        # Verify SQLite ACID commit reflected in live UI!
        page.wait_for_selector("text=DISPATCHED", timeout=8000)
        page.wait_for_selector("text=Authorization verified for Mateo Lim", timeout=8000)
        page.wait_for_selector("text=Incidents (1)", timeout=5000)
        page.wait_for_selector("text=SMS Receipts (1)", timeout=5000)
        page.wait_for_selector("text=VALID (", timeout=5000)

        # Verify SMS receipt tab renders the generated receipt
        page.get_by_role("tab", name="SMS Receipts (1)").click()
        page.wait_for_selector("text=OUTBOX_RECORDED", timeout=5000)
        page.wait_for_selector("text=[ColdChainRelay SG] CONFIRMED", timeout=5000)

        # Switch back to Incidents tab for clean screenshot
        page.get_by_role("tab", name="Incidents (1)").click()
        page.wait_for_selector("text=DTMF Verified", timeout=5000)

        desktop_overflow_after = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth")
        assert not desktop_overflow_after, "Desktop horizontal overflow after live session!"

        if SHOT_DIR:
            Path(SHOT_DIR).mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(Path(SHOT_DIR) / "desktop_1440_live.png"), full_page=True)

        # --- 2. Mobile 375x812 Responsive Verification ---
        mobile_ctx = browser.new_context(viewport={"width": 375, "height": 812})
        m_page = mobile_ctx.new_page()
        m_page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        m_page.on("pageerror", lambda err: page_errors.append(str(err)))

        m_page.goto(BASE_URL, wait_until="networkidle", timeout=15000)
        m_page.wait_for_selector("text=ColdChainRelay", timeout=5000)
        m_page.wait_for_selector("text=DISPATCHED", timeout=5000)

        mobile_overflow = m_page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth")
        assert not mobile_overflow, "Mobile 375px horizontal overflow detected!"

        if SHOT_DIR:
            m_page.screenshot(path=str(Path(SHOT_DIR) / "mobile_375_live.png"), full_page=True)

        browser.close()

    assert len(console_errors) == 0, f"Console errors: {console_errors}"
    assert len(page_errors) == 0, f"Page errors: {page_errors}"
    assert len(failed_requests) == 0, f"Failed requests: {failed_requests}"

    print(
        json.dumps(
            {
                "e2e": "PASS",
                "consoleErrors": 0,
                "pageErrors": 0,
                "failedRequests": 0,
                "desktopOverflow": False,
                "mobileOverflow": False,
                "bargeInReconciled": True,
                "dtmfAcidCommitted": True,
                "smsReceiptVerified": True,
            }
        )
    )


if __name__ == "__main__":
    main()

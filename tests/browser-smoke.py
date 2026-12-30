"""Exercise the real Running UI with synthetic data only. No Google credentials needed."""

from datetime import datetime, timedelta, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import json
import math
import os

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "test-results"


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def fixture(heart_rate_only=False):
    start = datetime(2026, 1, 2 if heart_rate_only else 1, 12, tzinfo=timezone.utc)
    start_stamp = start.isoformat().replace("+00:00", "Z")
    points = []
    for second in range(181):
        stamp = (start + timedelta(seconds=second)).isoformat().replace("+00:00", "Z")
        metrics = "" if heart_rate_only else (
            f"<DistanceMeters>{second * 2}</DistanceMeters>"
            f"<AltitudeMeters>{100 + math.sin(second / 30) * 5}</AltitudeMeters>"
            "<Position><LatitudeDegrees>40.123</LatitudeDegrees>"
            "<LongitudeDegrees>-80.456</LongitudeDegrees></Position>"
        )
        points.append(
            f"<Trackpoint><Time>{stamp}</Time>{metrics}"
            f"<HeartRateBpm><Value>{100 + second // 3}</Value></HeartRateBpm></Trackpoint>"
        )
    return (
        '<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">'
        f'<Activities><Activity Sport="Running"><Id>{start_stamp}</Id>'
        f'<Lap StartTime="{start_stamp}"><TotalTimeSeconds>180</TotalTimeSeconds><Track>'
        + "".join(points)
        + "</Track></Lap></Activity></Activities></TrainingCenterDatabase>"
    ).encode()


def run_checks(page, url):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(url + "#running", wait_until="networkidle")
    expect(page.locator("#running")).to_be_visible()
    expect(page.locator("#run-connection-settings")).to_be_attached()
    page.locator("#run-import").set_input_files(
        {"name": "Browser verification run.tcx", "mimeType": "application/xml", "buffer": fixture()}
    )
    expect(page.locator("#run-time")).to_be_visible()
    page.wait_for_function("window.Chart && Chart.getChart(document.getElementById('run-chart'))")
    assert page.evaluate("Chart.getChart(document.getElementById('run-chart')).data.datasets.length") == 3
    assert page.locator("#run-select option").count() == 1

    # Native keyboard interaction must update the inspector one second at a time.
    slider = page.locator("#run-time")
    slider.focus()
    slider.press("Home")
    slider.press("ArrowRight")
    expect(page.locator("#run-time-label")).to_have_text("0:01")
    slider.evaluate("e => { e.value = '90'; e.dispatchEvent(new Event('input', {bubbles:true})); }")
    expect(page.locator("#run-time-label")).to_have_text("1:30")
    expect(page.locator("#run-readings > div").nth(0).locator("strong")).to_have_text("13:25")
    expect(page.locator("#run-readings > div").nth(1).locator("strong")).to_have_text("130")
    expect(page.locator("#run-readings > div").nth(2).locator("strong")).to_have_text("+2.3")

    # Tapping the plotted data also moves the shared time cursor.
    page.locator("#run-chart").scroll_into_view_if_needed()
    pixel = page.evaluate("""() => {
      const chart = Chart.getChart(document.getElementById('run-chart'));
      return {x:chart.scales.x.getPixelForValue(60),y:(chart.chartArea.top+chart.chartArea.bottom)/2};
    }""")
    box = page.locator("#run-chart").bounding_box()
    page.mouse.click(box["x"] + pixel["x"], box["y"] + pixel["y"])
    expect(page.locator("#run-time-label")).to_have_text("1:00")
    page.screenshot(path=str(OUTPUT / "desktop.png"), full_page=True)

    # A reload must retain imported history in real IndexedDB.
    page.reload(wait_until="networkidle")
    expect(page.locator("#run-time")).to_be_visible()
    assert page.locator("#run-select option").count() == 1

    page.set_viewport_size({"width": 390, "height": 844})
    page.wait_for_function("document.documentElement.scrollWidth <= window.innerWidth")
    page.locator("#run-time").focus()
    page.locator("#run-time").press("End")
    expect(page.locator("#run-time-label")).to_have_text("3:00")
    page.screenshot(path=str(OUTPUT / "phone.png"), full_page=True)

    # Strength navigation and the existing session still work after leaving Running.
    page.locator('[data-tab="workout"]').click()
    expect(page.locator("#workout")).to_be_visible()
    assert page.locator("#workout [data-exercise]").count() > 0
    page.locator('[data-tab="running"]').click()
    expect(page.locator("#run-time")).to_be_visible()

    # Bad imports must not destroy the run already saved on the device.
    page.locator("#run-import").set_input_files(
        {"name": "broken.tcx", "mimeType": "application/xml", "buffer": b"<incomplete>"}
    )
    expect(page.locator(".run-message")).to_contain_text("complete TCX")
    assert page.locator("#run-select option").count() == 1

    # A run with only HR must render honest missing-data states instead of failing.
    page.locator("#run-import").set_input_files(
        {"name": "Heart rate only.tcx", "mimeType": "application/xml", "buffer": fixture(True)}
    )
    expect(page.locator(".run-availability")).to_contain_text("Pace readings unavailable")
    expect(page.locator(".run-availability")).to_contain_text("Elevation unavailable")
    expect(page.locator("#run-readings > div").nth(0).locator("strong")).to_have_text("—")
    expect(page.locator("#run-readings > div").nth(2).locator("strong")).to_have_text("—")
    assert page.locator("#run-select option").count() == 2
    original = page.locator("#run-select option").nth(1).get_attribute("value")
    page.locator("#run-select").select_option(original)
    expect(page.locator(".run-availability")).not_to_be_attached()
    assert not errors, "Browser errors: " + json.dumps(errors)
    print("PASS: TCX import, combined chart, slider, chart tap, persistence, run selection, phone layout, strength navigation, and missing-data handling")


def main():
    OUTPUT.mkdir(exist_ok=True)
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(ROOT)))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with sync_playwright() as playwright:
            args = {"headless": True}
            if os.environ.get("CHROMIUM_EXECUTABLE_PATH"):
                args["executable_path"] = os.environ["CHROMIUM_EXECUTABLE_PATH"]
            browser = playwright.chromium.launch(**args)
            context = browser.new_context(viewport={"width": 1440, "height": 1050}, service_workers="block")
            page = context.new_page()
            try:
                run_checks(page, f"http://127.0.0.1:{server.server_port}/")
            except Exception:
                page.screenshot(path=str(OUTPUT / "failure.png"), full_page=True)
                raise
            finally:
                browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()

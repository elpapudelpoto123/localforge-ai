"""Drive the real embedded UI against the C++ service in a temporary directory."""
import argparse
import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.async_api import async_playwright


async def test(args):
    with TemporaryDirectory() as temp, open(Path(temp) / "engine.log", "w") as logs:
        proc = await asyncio.create_subprocess_exec(args.bridge, temp, args.model,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=logs)
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(executable_path=args.chromium, args=["--no-sandbox"])
            page = await browser.new_page(viewport={"width": 1180, "height": 760})
            page.set_default_timeout(10000)
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))

            async def request(line):
                proc.stdin.write((line+"\n").encode())
                await proc.stdin.drain()

            async def listen():
                while line := await proc.stdout.readline():
                    await page.evaluate("window.receive(" + line.decode() + ")")

            await page.expose_function("postNative", request)
            await page.add_init_script("window.lfPost = m => postNative(JSON.stringify(m))")
            reader = asyncio.create_task(listen())
            try:
                await page.goto(Path(args.html).resolve().as_uri())
                click = page.click
                await page.wait_for_selector('[data-act="file"]')
                if args.shots:
                    await page.screenshot(path=args.shots+"/empty.png")
                await click('[data-act="file"]')
                await click('dialog button[type=submit]')
                await page.wait_for_selector('.model')
                await click('[data-act="editModel"]')
                await page.fill('[name=name]', 'Tiny <img src=x> · QA')
                await page.select_option('[name=template]', "plain")
                await page.fill('[name=context]', '256')
                await click('dialog button[type=submit]')
                assert not await page.locator("img").count()
                await click('[data-act="use"]')
                await click('[data-act="less"]')
                await click('[data-act="less"]')
                await click('nav [data-id=settings]')
                await page.fill('[name=max0]', "12")
                await click('#scale button[type=submit]')
                await click('nav [data-id=chat]')
                await page.fill('#draft', 'Once upon a time')
                await click('[data-act="send"]')
                await page.wait_for_selector('.assistant .bubble')
                assert await page.inner_text('.assistant .bubble')
                await click('nav [data-id=train]')
                await click('[data-act=fromChat]')
                await click('dialog button[type=submit]')
                await page.wait_for_selector('.example')
                await click('[data-act=pair]')
                await page.fill('[name=q]', 'Hello')
                await page.fill('[name=a]', 'world')
                await click('dialog button[type=submit]')
                await click('[data-id=setup]')
                await page.select_option('[name=mode]', "lite")
                await page.fill('[name=epochs]', '1')
                await click('#setup button[type=submit]')
                await page.wait_for_selector('[data-act=apply]:enabled', timeout=12000)
                await click('[data-act=apply]')
                await click('nav [data-id=models]')
                await page.set_viewport_size({"width":390,"height":780})
                if args.shots:
                    await page.screenshot(path=args.shots+"/models.png")
                for key in ("models", "settings", "train", "chat"):
                    await click("nav [data-id="+key+"]")
                    assert await page.evaluate("document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth + 1"), key
                await page.reload()
                await page.wait_for_selector(".assistant .bubble")
                assert not errors, errors
                print("UI + GGUF + persisted messages + LoRA OK")
            except Exception:
                print(errors, (await page.inner_text("body"))[-2000:])
                if args.shots:
                    await page.screenshot(path=args.shots+"/error.png")
                raise
            finally:
                proc.stdin.close()
                await proc.wait()
                reader.cancel()
                await browser.close()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    for arg in ("html", "bridge", "model", "shots", "chromium"):
        p.add_argument("--"+arg, required=arg not in ("shots", "chromium"))
    asyncio.run(test(p.parse_args()))

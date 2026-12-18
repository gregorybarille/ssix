/**
 * Save a picture of the window at `file`. WebKitWebDriver waits for a frame
 * before it takes one, and can wait for ever on a page with nothing moving:
 * a pixel that turns, in the page's own color, keeps the frames coming.
 */
export async function saveScreenshot(file: string): Promise<void> {
  await browser.execute(() => {
    const pixel = document.body.appendChild(document.createElement("div"));
    pixel.id = "keep-painting";
    pixel.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;background:var(--background)";
    const turn = (angle: number) => {
      pixel.style.transform = `rotate(${angle}deg)`;
      if (pixel.isConnected) requestAnimationFrame(() => turn(angle + 90));
    };
    turn(0);
  });
  try {
    await browser.saveScreenshot(file);
  } finally {
    await browser.execute(() => document.getElementById("keep-painting")?.remove());
  }
}

/**
 * Checks the node editor taken into a window of its own: that it arrives
 * styled and whole, that what is done in it — selecting, wiring, the menu,
 * Delete, Ctrl+Z — reaches the document, and that closing the window or
 * pressing Dock puts it back under the view.
 *
 *   npm run dev
 *   npm run verify:popout
 */
import { chromium } from "playwright";

const url = process.env.WIRECAD_URL ?? "http://localhost:5173/";
const executablePath = process.env.CHROMIUM_PATH;
const shots = process.env.SHOTS_DIR;

const browser = await chromium.launch({
  ...(executablePath === undefined ? {} : { executablePath }),
  args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
});
// NO_FLOAT=1 plays a browser without Picture-in-Picture, to try the fallback.
if (process.env.NO_FLOAT === '1') {
  await context.addInitScript(() => {
    delete window.documentPictureInPicture;
    delete Window.prototype.documentPictureInPicture;
  });
}
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(String(error)));

await page.goto(url, { waitUntil: "domcontentloaded" });
await page
  .locator("#kernel-status")
  .filter({ hasText: "kernel ready" })
  .waitFor({ timeout: 180_000 });

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} → ${detail}`);
};

const nodeCount = () =>
  page.evaluate(() => window.wirecad.graph.allNodes().length);
const viewportHeight = () =>
  page.evaluate(
    () => document.getElementById("viewport").getBoundingClientRect().height,
  );

/**
 * The button for each kind of window. Pop out floats where the browser can;
 * the same button says Dock while the editor is away.
 */
const MAIN_BUTTON = ".editor-popout:not(.editor-popout-window)";
const BUTTON = { floating: MAIN_BUTTON, window: ".editor-popout-window" };

/** Clicks a pop-out button and hands back the window it opens. */
async function popOut(kind) {
  const opened = context.waitForEvent("page");
  await page.locator(BUTTON[kind]).click();
  const popup = await opened;
  popup.on("pageerror", (error) => pageErrors.push(`popup: ${String(error)}`));
  await popup.locator(".node").first().waitFor({ state: "visible" });
  // The layout glides; let it arrive before aiming at anything.
  await popup.waitForTimeout(600);
  return popup;
}

/** Waits until the layout has stopped gliding: a port measured mid-glide is not there by the time the pointer is. */
async function settled() {
  let last = "";
  for (let i = 0; i < 60; i++) {
    const now = await page.evaluate(() =>
      JSON.stringify(window.wirecad.graph.allNodes().map((n) => n.position)),
    );
    if (now === last) return;
    last = now;
    await page.waitForTimeout(100);
  }
  throw new Error("the layout never stopped moving");
}

/** The middle of an element, after making sure a click there would land on it. */
async function centreOf(target, selector) {
  const at = await target.evaluate((sel) => {
    const element = document.querySelector(sel);
    if (element === null) return null;
    const rect = element.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { x, y, lands: hit === element || element.contains(hit) };
  }, selector);
  if (at === null) throw new Error(`nothing matches ${selector}`);
  if (!at.lands)
    throw new Error(`a click on ${selector} would land on something else`);
  return at;
}

/** Everything the editor does, done in one kind of window, then docked both ways. */
async function exercise(kind) {
  console.log(`\n${kind}:`);
  // ------------------------------------------------------------------- docked

  const dockedHeight = await viewportHeight();
  const nodesBefore = await nodeCount();

  // --------------------------------------------------------------- popped out

  const popup = await popOut(kind);
  // A floating window that quietly fell back to an ordinary one would pass the rest.
  const pip = await page.evaluate(
    () =>
      "documentPictureInPicture" in window &&
      documentPictureInPicture.window !== null,
  );
  check(
    "the right kind of window     ",
    pip === (kind === "floating"),
    pip ? "Picture-in-Picture" : "window.open",
  );

  check(
    "the editor leaves the page   ",
    await page.evaluate(() => document.getElementById("node-editor") === null),
    "no #node-editor left in the main document",
  );
  const inPopup = await popup.evaluate(
    () => document.querySelectorAll(".node").length,
  );
  check(
    "every node is in the window  ",
    inPopup === nodesBefore,
    `${inPopup} of ${nodesBefore}`,
  );

  const undockedHeight = await viewportHeight();
  check(
    "the view takes the room      ",
    undockedHeight > dockedHeight + 200,
    `${dockedHeight.toFixed(0)} → ${undockedHeight.toFixed(0)} px`,
  );

  const styled = await popup.evaluate(() => {
    const node = document.querySelector(".node");
    const style = getComputedStyle(node);
    const editor = document
      .getElementById("node-editor")
      .getBoundingClientRect();
    return {
      position: style.position,
      border: style.borderTopStyle,
      fills:
        editor.width === window.innerWidth &&
        editor.height === window.innerHeight,
    };
  });
  check(
    "the window has the styles    ",
    styled.position === "absolute" && styled.border === "solid",
    `node position ${styled.position}, border ${styled.border}`,
  );
  check("the editor fills the window  ", styled.fills, String(styled.fills));
  if (shots !== undefined) {
    await popup.screenshot({ path: `${shots}/popout-${kind}.png` });
    await page.screenshot({ path: `${shots}/popout-${kind}-main.png` });
  }

  // Selecting in the window selects in the document: the structure panel, on
  // the main page, follows.
  // The last solid feature: it is a body, so it has a row in the structure
  // panel, and nothing is built on it, so Delete takes it without asking.
  const box = await page.evaluate(() => {
    const { graph } = window.wirecad;
    const solids = graph.allNodes().filter((n) => n.type.startsWith("solid."));
    return (
      solids.find((n) => graph.outgoingEdges(n.id).length === 0)?.id ??
      solids.at(-1).id
    );
  });
  await popup.evaluate((id) => window.opener.wirecad.editor.reveal(id), box);
  await settled();
  await popup.waitForTimeout(450);
  let header = await centreOf(
    popup,
    `.node[data-node-id="${box}"] .node-header`,
  );
  await popup.mouse.click(header.x, header.y);
  const selected = await page.evaluate(
    () => document.querySelectorAll("#structure .structure-selected").length,
  );
  check(
    "a click there selects here   ",
    (await popup
      .locator(`.node[data-node-id="${box}"].node-selected`)
      .count()) === 1 && selected > 0,
    `${selected} structure row(s) lit`,
  );

  // The menu opens in the window, and Escape in the window closes it.
  await popup.mouse.click(header.x, header.y, { button: "right" });
  const menuOpen = await popup.locator(".menu").count();
  await popup.keyboard.press("Escape");
  const menuAfter = await popup.locator(".menu").count();
  check(
    "the menu opens and closes    ",
    menuOpen === 1 && menuAfter === 0,
    `${menuOpen} then ${menuAfter}`,
  );

  // A wire dropped in the window lands on the port under it: the drop is looked
  // up in the window's own document, not the page's.
  const edge = await page.evaluate(() => {
    const { graph } = window.wirecad;
    const chosen = graph.allEdges()[0];
    graph.disconnect(chosen.id);
    return chosen;
  });
  await settled();
  await popup.evaluate(
    (id) => window.opener.wirecad.editor.reveal(id),
    edge.to.node,
  );
  await popup.waitForTimeout(450);
  const from = await centreOf(
    popup,
    `.port[data-node-id="${edge.from.node}"][data-port-id="${edge.from.port}"][data-direction="output"]`,
  );
  const to = await centreOf(
    popup,
    `.port[data-node-id="${edge.to.node}"][data-port-id="${edge.to.port}"][data-direction="input"]`,
  );
  await popup.mouse.move(from.x, from.y);
  await popup.mouse.down();
  await popup.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, {
    steps: 5,
  });
  await popup.mouse.move(to.x, to.y, { steps: 5 });
  await popup.mouse.up();
  const rewired = await page.evaluate(
    (e) =>
      window.wirecad.graph.incomingEdge(e.to.node, e.to.port)?.from ?? null,
    edge,
  );
  check(
    "a wire drawn there connects  ",
    rewired?.node === edge.from.node && rewired?.port === edge.from.port,
    JSON.stringify(rewired),
  );

  // Delete and Ctrl+Z, both pressed in the window. The editor hears the first;
  // the second is the page's shortcut, which the window has to be lent.
  await settled();
  await popup.evaluate((id) => window.opener.wirecad.editor.reveal(id), box);
  await popup.waitForTimeout(450);
  header = await centreOf(popup, `.node[data-node-id="${box}"] .node-header`);
  await popup.mouse.click(header.x, header.y);
  await popup.keyboard.press("Delete");
  const afterDelete = await nodeCount();
  await popup.keyboard.press("Control+z");
  const afterUndo = await nodeCount();
  check(
    "Delete then Ctrl+Z there     ",
    afterDelete < nodesBefore && afterUndo === nodesBefore,
    `${nodesBefore} → ${afterDelete} → ${afterUndo}`,
  );

  // ---------------------------------------------------------------- docking

  await popup.close();
  await page
    .locator("#node-editor .node")
    .first()
    .waitFor({ state: "visible", timeout: 3000 });
  check(
    "closing the window docks it  ",
    (await page.locator("main.editor-detached").count()) === 0 &&
      Math.abs((await viewportHeight()) - dockedHeight) < 2,
    `view back to ${(await viewportHeight()).toFixed(0)} px`,
  );
  check(
    "the button says Pop out again",
    (await page.locator(MAIN_BUTTON).textContent()) === "Pop out",
    await page.locator(MAIN_BUTTON).textContent(),
  );

  const again = await popOut(kind);
  const dock = await centreOf(again, MAIN_BUTTON);
  check(
    "it says Dock in the window   ",
    (await again.locator(MAIN_BUTTON).textContent()) === "Dock",
    "",
  );
  const closed = again.waitForEvent("close");
  await again.mouse.click(dock.x, dock.y);
  await closed;
  check(
    "Dock puts it back            ",
    (await page.locator("#node-editor .node").count()) === nodesBefore,
    `${await page.locator("#node-editor .node").count()} nodes under the view`,
  );
}

const floats = await page.evaluate(
  () => "documentPictureInPicture" in window && window.isSecureContext,
);
if (floats) {
  check(
    "Pop out floats, Window offered",
    (await page.locator(BUTTON.window).isVisible()) &&
      (await page.locator(MAIN_BUTTON).getAttribute("title")).includes(
        "stays on top",
      ),
    await page.locator(MAIN_BUTTON).getAttribute("title"),
  );
  await exercise("floating");
  await exercise("window");
} else {
  // The headless shell has no Picture-in-Picture: CHROMIUM_PATH gives the full browser.
  console.log("SKIP  floating: this browser cannot float a window");
  check(
    "no Window button without it",
    !(await page.locator(BUTTON.window).isVisible()),
    "",
  );
  BUTTON.window = MAIN_BUTTON;
  await exercise("window");
}

console.log("");
check(
  "nothing threw                ",
  pageErrors.length === 0,
  pageErrors.join(" | ") || "clean",
);

await browser.close();
if (failures > 0) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall passed");

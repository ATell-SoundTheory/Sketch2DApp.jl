import { expect, test, type Page } from "@playwright/test";

async function open(page: Page, example?: string) {
  await page.goto("/");
  await expect(page.locator("#statusbar")).toContainText("Connected");
  await page.getByRole("button", { name: "File" }).click();
  await page.locator("#menu").getByRole("button", { name: example ?? "New sketch" }).click();
  await expect(page.locator("#menu")).toBeHidden();
}
const labels = (page: Page) => page.locator("#canvas .dim text");
const section = async (page: Page, key: string) => {
  const d = page.locator(`#browser details[data-key=${key}]`);
  if (!(await d.evaluate((e: HTMLDetailsElement) => e.open))) await d.locator("summary").click();
};
async function addParameter(page: Page, name: string, expr: string) {
  await section(page, "parameters");
  await page.locator("[data-act=addparam]").click();
  const input = page.locator("input.pname:focus");
  await input.fill(name);
  await input.press("Enter");
  const e = page.locator(`[data-pexpr="${name}"]`);
  await e.fill(expr);
  await e.press("Enter");
}

test("draw a line and undo it", async ({ page }) => {
  await open(page);
  await expect(page.locator("#canvas path.ent")).toHaveCount(0);
  await page.locator("[data-tool=line]:visible").click();
  const box = (await page.locator("#canvas").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2 - 100, box.y + box.height / 2);
  await page.mouse.click(box.x + box.width / 2 + 100, box.y + box.height / 2 - 30);
  await page.keyboard.press("Escape");
  await expect(page.locator("#canvas path.ent")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator("#canvas path.ent")).toHaveCount(0);
});

test("parameters drive dimensions", async ({ page }) => {
  await open(page, "Mounting bracket");
  await addParameter(page, "width", "90");
  await addParameter(page, "wall", "width / 15");
  await expect(page.locator("#browser li.param").nth(1)).toContainText("= 6 mm");
  await section(page, "dimensions");
  await page.locator("[data-dim='20']").fill("base = width - 10");
  await page.locator("[data-dim='20']").press("Enter");
  await expect(labels(page).filter({ hasText: "base = 80" })).toHaveCount(1);
  await page.locator("[data-dim='47']").fill("wall");
  await page.locator("[data-dim='47']").press("Enter");
  await expect(labels(page).filter({ hasText: "fx: 6" })).toHaveCount(1);
  // changing a parameter updates everything that uses it
  await page.locator("[data-pexpr=width]").fill("120");
  await page.locator("[data-pexpr=width]").press("Enter");
  await expect(labels(page).filter({ hasText: "base = 110" })).toHaveCount(1);
  await expect(labels(page).filter({ hasText: "fx: 8" })).toHaveCount(1);
  // a length plus an angle is refused and the old value stays
  await page.locator("[data-dim='48']").fill("wall + 3 deg");
  await page.locator("[data-dim='48']").press("Enter");
  await expect(page.locator("#toast")).toContainText("length and an angle");
  await expect(page.locator("[data-dim='48']")).toHaveValue("6");
  // in use: cannot delete
  await page.locator('[data-pdel="width"]').click();
  await expect(page.locator("#toast")).toContainText("still used by");
});

test("the value box previews expressions and names values", async ({ page }) => {
  await open(page, "Mounting bracket");
  await addParameter(page, "width", "90");
  // the text lets taps through to the hit area of the dimension below it
  const t = (await page.locator("#canvas .dim[data-constraint='20'] text").boundingBox())!;
  await page.mouse.click(t.x + t.width / 2, t.y + t.height / 2);
  const input = page.locator("#float input");
  await expect(input).toHaveValue("80");
  await input.fill("width / 2");
  await expect(page.locator("#float .preview")).toHaveText("= 45 mm");
  await input.fill("width + 3 deg");
  await expect(page.locator("#float .preview")).toContainText("length and an angle");
  await input.fill("span = width - 5");
  await expect(page.locator("#float .preview")).toHaveText("= 85 mm, named span");
  await input.press("Enter");
  await expect(labels(page).filter({ hasText: "span = 85" })).toHaveCount(1);
});

test("a dimension the sketch already defines can measure instead", async ({ page }) => {
  await open(page, "Mounting bracket");
  await page.locator("[data-tool=dimension]:visible").click();
  await section(page, "geometry");
  await page.locator("#browser li[data-entity='7']").click();
  await page.locator("button[data-act=done]").click();
  await page.locator("#float input").fill("100");
  await page.locator("#float input").press("Enter");
  await page.getByRole("button", { name: "Measure it instead" }).click();
  await expect(labels(page).filter({ hasText: "(80)" })).toHaveCount(1);
  await expect(page.locator(".status")).toContainText("Fully constrained");
});

test("feature values take expressions and new names", async ({ page }) => {
  await open(page, "Mounting bracket");
  await section(page, "features");
  await page.locator("#browser li[data-feature]").first().click();
  const copies = page.locator("[data-field=n]");
  await expect(copies).toBeVisible();
  await copies.fill("holes = 5");
  await copies.press("Enter");
  await section(page, "parameters");
  await expect(page.locator("[data-pexpr=holes]")).toHaveValue("5");
  await expect(page.locator("[data-field=n]")).toHaveValue("holes");
  await page.locator("[data-pexpr=holes]").fill("2");
  await page.locator("[data-pexpr=holes]").press("Enter");
  await expect(page.locator("#palette .fx")).toHaveText("= 2");
});

test("construction mode draws dashed helpers", async ({ page }) => {
  await open(page);
  await page.locator("[data-tool=line]:visible").click();
  await page.locator("#prompt [data-act=consmode]").click();
  await expect(page.locator("#prompt [data-act=consmode]")).toHaveClass(/on/);
  const box = (await page.locator("#canvas").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2 - 80, box.y + box.height / 2 + 40);
  await page.mouse.click(box.x + box.width / 2 + 80, box.y + box.height / 2 - 40);
  await page.keyboard.press("Escape");
  await expect(page.locator("#canvas path.ent.construction")).toHaveCount(1);
  // and back to normal geometry from the selection
  await page.keyboard.press("Escape");
  await section(page, "geometry");
  await page.locator("#browser li[data-entity]").filter({ hasText: "Line" }).click();
  await page.locator("#palette [data-cons]").uncheck();
  await expect(page.locator("#canvas path.ent.construction")).toHaveCount(0);
});

test("dimensions and constraint icons can be hidden", async ({ page }) => {
  await open(page, "Mounting bracket");
  await expect(labels(page).first()).toBeVisible();
  const n = await labels(page).count();
  expect(n).toBeGreaterThan(5);
  await page.locator("#navbar [data-act=togdims]").click();
  await expect(labels(page)).toHaveCount(0);
  await expect(page.locator("#canvas .badge").first()).toBeVisible();
  await page.keyboard.press("b");
  await expect(page.locator("#canvas .badge")).toHaveCount(0);
  await page.keyboard.press("v");
  await expect(labels(page)).toHaveCount(n);
});

test("names are suggested while typing", async ({ page }) => {
  await open(page, "Mounting bracket");
  await addParameter(page, "width", "90");
  await addParameter(page, "wall", "6");
  const dim = page.locator("[data-dim='20']");
  await dim.fill("");
  await dim.pressSequentially("2 * wi");
  await expect(page.locator("#suggest")).toBeVisible();
  await expect(page.locator("#suggest .sitem").first()).toContainText("width");
  await dim.press("Tab");
  await expect(dim).toHaveValue("2 * width");
  await dim.pressSequentially(" - 3 mm");
  await expect(page.locator("#suggest")).toBeHidden(); // no suggestions for units after numbers
  await dim.press("Enter");
  await expect(labels(page).filter({ hasText: "fx: 177" })).toHaveCount(1);
});

test("sets of parameter values switch the design", async ({ page }) => {
  await open(page, "Mounting bracket");
  await addParameter(page, "width", "80");
  await section(page, "dimensions");
  await page.locator("[data-dim='20']").fill("width");
  await page.locator("[data-dim='20']").press("Enter");
  await page.locator("#cfgname").fill("Small");
  await page.locator("[data-act=savecfg]").click();
  await page.locator("[data-pexpr=width]").fill("120");
  await page.locator("[data-pexpr=width]").press("Enter");
  await page.locator("#cfgname").fill("Large");
  await page.locator("[data-act=savecfg]").click();
  await expect(page.locator("li.config.active")).toHaveText("Large");
  await page.locator('li.config[data-config="Small"]').click();
  await expect(labels(page).filter({ hasText: "fx: 80" })).toHaveCount(1);
  await expect(page.locator("li.config.active")).toHaveText("Small");
});

test("a new dimension is placed clear of existing labels", async ({ page }) => {
  await open(page, "Mounting bracket");
  await page.locator("[data-tool=dimension]:visible").click();
  await section(page, "geometry");
  await page.locator("#browser li[data-entity='7']").click();
  await page.locator("button[data-act=done]").click();
  await page.locator("#float input").fill("100");
  await page.locator("#float input").press("Enter");
  await page.getByRole("button", { name: "Measure it instead" }).click();
  const a = (await labels(page).filter({ hasText: "(80)" }).boundingBox())!;
  const b = (await labels(page).filter({ hasText: /^80$/ }).boundingBox())!;
  expect(Math.abs(a.y - b.y) > 12 || Math.abs(a.x - b.x) > (a.width + b.width) / 2).toBeTruthy();
});

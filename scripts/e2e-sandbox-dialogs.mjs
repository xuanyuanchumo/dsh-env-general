import { check, waitUntil } from "./e2e-sandbox-support.mjs";
export async function runDialogChecks({ page, ids }) {
  const selectButton = page.getByText("自选配置", { exact: true }).first();
  if (await selectButton.count()) {
    await selectButton.click({ force: true });
    await waitUntil(
      async () => {
        const text = await page.locator("body").innerText();
        return text.includes("自选运行环境") && (await page.locator('input[type="checkbox"]').count()) >= ids.length;
      },
      4_000,
    );
    const body = await page.locator("body").innerText();
    const boxes = await page.locator('input[type="checkbox"]').count();
    check("runtime select modal", body.includes("自选运行环境") && boxes >= ids.length);
    const selectSearch = page.getByPlaceholder("搜索运行时").first();
    if (await selectSearch.count()) {
      await selectSearch.fill("zzzz-no-runtime");
      await page.waitForTimeout(120);
      const emptyShown = (await page.locator("body").innerText()).includes("没有匹配的运行时");
      await selectSearch.press("Escape");
      await page.waitForTimeout(120);
      check(
        "runtime select search escape",
        emptyShown && (await selectSearch.inputValue()) === "",
      );
      await page.getByText("清空", { exact: true }).first().click({ force: true });
      await waitUntil(
        async () =>
          (await page
            .locator('.dsh-env-select-row input[type="checkbox"]:checked')
            .count()) === 0,
        2_000,
      );
      const afterClear = await page
        .locator('.dsh-env-select-row input[type="checkbox"]:checked')
        .count();
      await page.getByText("全选", { exact: true }).first().click({ force: true });
      await waitUntil(
        async () => {
          const total = await page.locator('.dsh-env-select-row input[type="checkbox"]').count();
          const checked = await page
            .locator('.dsh-env-select-row input[type="checkbox"]:checked')
            .count();
          return total > 0 && checked === total;
        },
        2_000,
      );
      const totalRows = await page.locator('.dsh-env-select-row input[type="checkbox"]').count();
      const checkedRows = await page
        .locator('.dsh-env-select-row input[type="checkbox"]:checked')
        .count();
      check(
        "runtime select all clear",
        afterClear === 0 && totalRows > 0 && checkedRows === totalRows,
      );
    } else {
      check("runtime select search escape", false, "search input missing");
      check("runtime select all clear", false, "search input missing");
    }
    await page.getByText("取消", { exact: true }).first().click({ force: true });
  }
  const addRuntime = page.getByText("新增自定义", { exact: true }).first();
  if (await addRuntime.count()) {
    await addRuntime.click({ force: true });
    await page.waitForTimeout(300);
    const body = await page.locator("body").innerText();
    const inputs = await page.locator(".dsh-env-input").count();
    check("custom runtime modal", body.includes("新增自定义运行时") && inputs >= 8);
    await page.getByText("取消", { exact: true }).first().click({ force: true });
  }
  const sourceButton = page.getByText("源", { exact: true }).first();
  if (await sourceButton.count()) {
    await sourceButton.click({ force: true });
    await page.waitForTimeout(300);
    const body = await page.locator("body").innerText();
    check(
      "version sources modal",
      body.includes("版本源") &&
        body.includes("新增或覆盖用户源") &&
        body.includes("导入用户源") &&
        body.includes("导出用户源") &&
        body.includes("归档签名公钥（可选）") &&
        body.includes("索引签名公钥（可选）") &&
        body.includes("索引签名地址模板（可选）") &&
        body.includes("索引签名格式") &&
        body.includes("manifest · JSON 清单") &&
        body.includes("归档签名附加公钥（轮换，可选）") &&
        body.includes("索引签名附加公钥（轮换，可选）") &&
        body.includes("添加公钥"),
    );
    // Switching the index signature to manifest reveals the validity-cap input.
    const manifestSelect = page.locator('select:has(option[value="manifest"])').first();
    if (await manifestSelect.count()) {
      await manifestSelect.selectOption("manifest");
      await page.waitForTimeout(200);
      const manifestBody = await page.locator("body").innerText();
      check(
        "index manifest validity cap field",
        manifestBody.includes("清单最长有效期（天，默认 30，0 为不限）"),
      );
    }
    // Adding a rotation key reveals the revocation checkbox and expiry hint.
    const addKeyButton = page.getByText("添加公钥", { exact: true }).first();
    if (await addKeyButton.count()) {
      await addKeyButton.click({ force: true });
      await page.waitForTimeout(200);
      const keyBody = await page.locator("body").innerText();
      check(
        "keyring revocation and expiry fields",
        keyBody.includes("已吊销") &&
          keyBody.includes("任一未吊销且未过期的公钥验签通过即可；含主公钥最多 8 把。"),
      );
    }
    // v0.9.16: threshold, offline revocation list and archive algorithm fields.
    const policyBody = await page.locator("body").innerText();
    check(
      "threshold and revocation-list policy fields",
      policyBody.includes("归档签名阈值（M-of-N，1-8，默认 1）") &&
        policyBody.includes("归档签名吊销列表（密钥 id，逗号分隔）") &&
        policyBody.includes("离线吊销列表：列出的密钥 id 永不验签，无需逐把标记 revoked。") &&
        policyBody.includes("归档签名算法"),
    );
    // Choosing the GPG archive algorithm reveals the keyring trust-root input.
    const gpgSelect = page.locator('select:has(option[value="gpg"])').first();
    if (await gpgSelect.count()) {
      await gpgSelect.selectOption("gpg");
      await page.waitForTimeout(200);
      const gpgBody = await page.locator("body").innerText();
      check(
        "gpg keyring trust-root field",
        gpgBody.includes("GPG 仅用于归档分离签名；缺少 gpg 或 keyring 时失败关闭。"),
      );
      await gpgSelect.selectOption("ed25519-sha256");
      await page.waitForTimeout(150);
    }
    await page.getByText("关闭", { exact: true }).first().click({ force: true });
  }
  const importButton = page.getByText("导入项目版本", { exact: true }).first();
  if (await importButton.count()) {
    await importButton.click({ force: true });
    await page.waitForTimeout(800);
    const body = await page.locator("body").innerText();
    check(
      "runtime import modal",
      body.includes("从项目版本文件导入") &&
        body.includes(".nvmrc") &&
        body.includes("node") &&
        body.includes("需安装") &&
        body.includes("ruby") &&
        body.includes("无此族") &&
        body.includes("mise.toml") &&
        body.includes("package.json") &&
        body.includes("pnpm"),
      body.slice(0, 200),
    );
    await page.getByText("关闭", { exact: true }).last().click({ force: true });
  } else {
    check("runtime import modal", false, "导入项目版本 not found");
  }

  const lockButton = page.getByText("锁文件", { exact: true }).first();
  if (await lockButton.count()) {
    await lockButton.click({ force: true });
    await page.waitForTimeout(300);
    const body = await page.locator("body").innerText();
    check(
      "runtime lockfile modal",
      body.includes("运行时锁文件") &&
        body.includes("预览导出") &&
        body.includes("写入锁文件") &&
        body.includes("严格校验"),
      body.slice(0, 200),
    );
    await page.getByText("预览导出", { exact: true }).first().click({ force: true });
    await page.waitForTimeout(800);
    const previewBody = await page.locator("body").innerText();
    check(
      "runtime lockfile preview",
      previewBody.includes("预览完成") || previewBody.includes("尚未写入"),
      previewBody.slice(0, 240),
    );
    await page.getByText("关闭", { exact: true }).last().click({ force: true });
  } else {
    check("runtime lockfile modal", false, "锁文件 not found");
  }
}

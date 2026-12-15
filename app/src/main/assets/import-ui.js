(() => {
  let busy = false;
  let updateStatus;
  const words = () => window.paiquanRequire("utils/i18n.js").getLang() === "en" ? {
    page: "Me", title: "Match records", action: "Import CSV", scan: "Scan to import",
    help: "Open Settings → Send to phone in Evo on your computer.",
    receiving: "Receiving records from Evo…", pairing: "Pairing with your computer…", paired: "Computer paired. Records sync automatically while both devices are on the same network.",
    code: "Scan the transfer code in Evo on your computer.",
    expired: "Generate a new QR code in Evo and scan it again.",
    network: "Could not reach Evo. Check that both devices are on the same network and generate a new code.",
    camera: "Could not open the camera. You can also import a CSV file.",
    reading: "Importing records…", invalid: "Choose a valid Evo CSV export.",
    empty: "This CSV contains no matches.", large: "Choose a CSV under 16 MB.",
    read: "Could not open the file. Save it to Downloads and select it again.",
    save: "Could not save matches on this device. Check the available storage and try again.",
    failed: "Could not import matches. Reopen Evo and try again.",
    history: "Could not read local matches. Reopen Evo and try again.",
    done: ({ added, existing, skipped }) =>
      added + " added · " + existing + " existing" + (skipped ? " · " + skipped + " invalid" : ""),
  } : {
    page: "我的", title: "战绩记录", action: "导入 CSV", scan: "扫码导入",
    help: "在电脑版 Evo 打开「设置 → 传到手机」。",
    receiving: "正在从电脑接收战绩…", pairing: "正在与电脑配对…", paired: "配对成功。手机和电脑在同一局域网时会自动同步战绩。",
    code: "请扫描电脑版 Evo 的战绩传输二维码。",
    expired: "请在电脑上重新生成二维码，再扫一次。",
    network: "连不上电脑。请确认两台设备连到同一个路由器，再重新生成二维码。",
    camera: "无法打开相机，也可以选择 CSV 文件导入。",
    reading: "正在导入战绩…", invalid: "请选择电脑版 Evo 导出的有效 CSV。",
    empty: "这份 CSV 没有对局记录。", large: "请选择 16 MB 以内的 CSV。",
    read: "无法读取文件。请先存到手机的「下载」文件夹，再重新选择。",
    save: "无法保存战绩。请检查手机剩余存储空间后重试。",
    failed: "导入失败。请重新打开 Evo 后重试。",
    history: "无法读取本机战绩。请重新打开 Evo 后重试。",
    done: ({ added, existing, skipped }) =>
      "新增 " + added + " 局 · 已有 " + existing + " 局" + (skipped ? " · 跳过 " + skipped + " 行" : ""),
  };

  function importCsv() {
    if (busy) return;
    if (!window.PaiquanAndroid?.chooseRecordFile) {
      window.wx.showToast({ title: words().failed });
      return;
    }
    busy = true;
    window.PaiquanAndroid.chooseRecordFile();
  }

  function scanCode() {
    if (busy) return;
    if (!window.PaiquanAndroid?.scanRecordCode) {
      window.onEvoImport("camera_error");
      return;
    }
    busy = true;
    window.PaiquanAndroid.scanRecordCode(window.paiquanRequire("utils/i18n.js").getLang() === "en");
  }

  window.refreshEvoProfile = () => document.getElementById("paiquan-link")?.refreshMetrics();

  window.chooseEvoImport = () => {
    if (busy) return;
    const copy = words();
    window.wx.showActionSheet({ title: copy.title, itemList: [copy.scan, copy.action],
      success: ({ tapIndex }) => tapIndex === 0 ? scanCode() : importCsv() });
  };

  window.onEvoImport = async (status) => {
    if (status === "receiving") {
      busy = true;
      updateStatus?.(words().receiving);
      window.wx.showLoading({ title: words().receiving });
      return;
    }
    if (status === "pairing") {
      busy = true;
      updateStatus?.(words().pairing);
      return;
    }
    if (status === "paired") {
      busy = false;
      updateStatus?.(words().paired);
      window.evoGlass?.pulse("#paiquan-link .paiquan-link-primary");
      window.wx.showToast({ title: words().paired });
      return;
    }
    try {
      if (status === "cancel") return;
      if (status !== "ready") throw new Error(status);
      busy = true;
      updateStatus?.(words().reading);
      window.wx.showLoading({ title: words().reading });
      const counts = await window.evoRecords.importFile();
      sessionStorage.setItem("evo-import-result", words().done(counts));
      location.hash = "import";
      location.reload();
    } catch (error) {
      const copy = words();
      const messages = {
        invalid_csv: copy.invalid, empty_csv: copy.empty, too_large: copy.large,
        read_error: copy.read, save_error: copy.save,
        invalid_code: copy.code, expired: copy.expired, network: copy.network, camera_error: copy.camera,
      };
      const message = messages[error.message] || copy.failed;
      updateStatus?.(message);
      window.wx.showToast({ title: message });
    } finally {
      busy = false;
    }
  };

  window.onEvoLanSync = async (device, message) => {
    try {
      const update = JSON.parse(message);
      await window.evoRecords.applyLanSync(device, update);
      window.PaiquanAndroid?.lanSyncApplied(device, update.epoch, update.cursor);
      window.refreshEvoRecords?.();
      window.refreshEvoProfile?.();
    } catch (_) {
      updateStatus?.(words().failed);
    }
  };

  window.showEvoImport = (page, root) => {
    const previous = document.getElementById("paiquan-link");
    const parent = root.querySelector(".me-wrap");
    if (page.route !== "pages/me/me" || !parent) { previous?.remove(); return; }
    if (previous?.dataset.lang === page.data.lang) {
      if (parent.firstChild !== previous) parent.prepend(previous);
      return;
    }
    previous?.remove();
    const copy = words();
    const panel = document.createElement("header");
    panel.id = "paiquan-link";
    panel.className = "paiquan-profile";
    panel.dataset.lang = page.data.lang;
    const card = document.createElement("section");
    card.className = "paiquan-link";
    const icon = window.evoIcon("monitor", "paiquan-link-icon");
    const heading = document.createElement("h2");
    heading.className = "paiquan-link-title";
    heading.textContent = copy.title;
    const status = document.createElement("p");
    status.className = "paiquan-link-detail";
    status.id = "evo-import-status";
    status.setAttribute("role", "status");
    status.textContent = copy.help;
    updateStatus = (message) => { if (status.isConnected) status.textContent = message; };
    const actions = document.createElement("div");
    actions.className = "paiquan-link-actions";
    const scan = document.createElement("button");
    scan.type = "button";
    scan.className = "paiquan-link-button paiquan-link-primary";
    scan.textContent = copy.scan;
    scan.prepend(window.evoIcon("qr-code"));
    scan.setAttribute("aria-describedby", status.id);
    scan.onclick = scanCode;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "paiquan-link-button";
    button.textContent = copy.action;
    button.prepend(window.evoIcon("import"));
    button.setAttribute("aria-describedby", status.id);
    button.onclick = importCsv;
    actions.append(scan, button);
    card.append(icon, heading, status, actions);
    const summary = document.createElement("dl");
    summary.className = "profile-metrics";
    summary.hidden = true;
    panel.append(summary, card);
    window.mountEvoSync?.(panel, page.data.lang === "en");
    parent.prepend(panel);

    const t = window.paiquanRequire("utils/i18n.js").T(page.data.lang);
    const view = window.paiquanRequire("evo/utils/view.js");
    let metricsRequest = 0;
    panel.refreshMetrics = async () => {
      const request = ++metricsRequest;
      try {
        const { total, wins, peak } = await window.evoRecords.query({ action: "me", account: "all" });
        if (request !== metricsRequest || !panel.isConnected) return;
        summary.replaceChildren();
        summary.hidden = !total;
        if (!total) return;
        for (const [label, value] of [[t.meStatMatches, total], [t.meStatWins, wins],
          [t.meStatPeak, peak ? view.tierName(peak.tier, peak.division, t) : "—"]]) {
          const column = document.createElement("div");
          const term = document.createElement("dt");
          const detail = document.createElement("dd");
          term.textContent = label;
          detail.textContent = value;
          column.append(term, detail);
          summary.append(column);
        }
      } catch {
        if (request === metricsRequest && status.isConnected && !busy) status.textContent = copy.history;
      }
    };
    panel.refreshMetrics();
  };
})();

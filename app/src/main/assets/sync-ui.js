(() => {
  const requests = new Map();
  let user;
  let busy = false;
  let timer;
  let delay = 30000;
  let status = "";
  let statusTime;
  let renderStatus;
  let refreshPanel;

  const text = {
    zh: {
      title: "Evo 账户 · 自动同步", email: "邮箱", code: "验证码", send: "发送验证码", login: "登录",
      logout: "退出登录", sync: "立即同步", setup: "在电脑 Evo 的账户页开启「手机战绩同步」，再用同一邮箱登录。",
      sent: "验证码已发送", waiting: "正在处理…", syncing: "正在同步…", done: "上次同步",
      bad_email: "请检查邮箱地址", bad_code: "验证码不正确", no_code: "请先发送验证码",
      expired: "验证码已过期，请重新发送", too_often: "请求太频繁，请稍后重试", busy: "暂时无法发送验证码，请稍后重试",
      signed_out: "登录已失效，请重新登录", unavailable: "同步服务暂时不可用，稍后会自动重试",
    },
    en: {
      title: "Evo account · Automatic sync", email: "Email", code: "Verification code", send: "Send code", login: "Sign in",
      logout: "Sign out", sync: "Sync now", setup: "Turn on Mobile match sync in Evo on your PC, then sign in with the same email.",
      sent: "Verification code sent", waiting: "Please wait…", syncing: "Syncing…", done: "Last synced",
      bad_email: "Check your email address", bad_code: "Incorrect verification code", no_code: "Send a verification code first",
      expired: "The code has expired. Request a new one.", too_often: "Too many requests. Try again later.",
      busy: "Couldn't send a verification code. Try again later.",
      signed_out: "Your session expired. Sign in again.", unavailable: "Sync is temporarily unavailable. Evo will retry automatically.",
    },
  };

  window.onEvoAccount = (id, message) => {
    const request = requests.get(id);
    if (!request) return;
    clearTimeout(request.timeout);
    requests.delete(id);
    request.resolve(JSON.parse(message));
  };

  function call(action, args = {}) {
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      const timeout = setTimeout(() => {
        requests.delete(id);
        resolve({ ok: false, error: "unavailable" });
      }, 40000);
      requests.set(id, { resolve, timeout });
      window.PaiquanAndroid.accountRequest(id, action, JSON.stringify(args));
    });
  }

  function feedback(next) {
    status = next;
    renderStatus?.();
  }

  function setUser(account) {
    user = account || null;
    statusTime = undefined;
    if (window.evoRecords.useCloudAccount(user?.id || null)) window.refreshEvoRecords?.();
    refreshPanel?.();
  }

  function schedule(ms = delay) {
    clearTimeout(timer);
    if (user && !document.hidden) timer = setTimeout(sync, ms);
  }

  async function sync() {
    if (busy || !user || document.hidden) return;
    busy = true;
    feedback("syncing");
    const id = user.id;
    let changed = false;
    try {
      let cursor = await window.evoRecords.cloudCursor(id);
      for (let page = 0; page < 8; page++) {
        const result = await call("pull", { account: id, after: cursor });
        if (result.error === "signed_out") {
          setUser(null);
          await window.evoRecords.clearCloud();
          feedback("signed_out");
          return;
        }
        if (!result.ok) throw new Error(result.error);
        if (!Array.isArray(result.changes) || !Number.isSafeInteger(result.cursor) ||
            result.cursor < cursor || (result.more && result.cursor === cursor) ||
            (result.changes.length && result.cursor === cursor)) throw new Error("bad_response");
        if (result.changes.length) {
          await window.evoRecords.updateCloud(id, result);
          changed = true;
        }
        cursor = result.cursor;
        if (!result.more) {
          delay = 30000;
          statusTime = new Date();
          feedback("done");
          return;
        }
      }
      delay = 4000;
    } catch (error) {
      delay = Math.min(Math.max(30000, delay * 2), 300000);
      feedback(error.message === "too_often" ? "too_often" : "unavailable");
    } finally {
      busy = false;
      if (changed) window.refreshEvoRecords?.();
      schedule();
    }
  }

  window.mountEvoSync = (panel, english) => {
    if (!window.PaiquanAndroid?.accountRequest) return;
    const copy = text[english ? "en" : "zh"];
    const card = document.createElement("section");
    card.className = "paiquan-link evo-sync";
    const title = document.createElement("h2");
    title.className = "paiquan-link-title";
    title.textContent = copy.title;
    const description = document.createElement("p");
    description.className = "paiquan-link-detail";
    const output = document.createElement("p");
    output.className = "paiquan-link-detail";
    output.setAttribute("role", "status");
    const form = document.createElement("form");
    const actions = document.createElement("div");
    actions.className = "paiquan-link-actions";
    function field(labelText, type, complete, maxLength) {
      const label = document.createElement("label");
      label.append(labelText);
      const input = document.createElement("input");
      input.type = type;
      input.autocomplete = complete;
      input.maxLength = maxLength;
      input.required = true;
      label.append(input);
      form.append(label);
      return input;
    }
    const email = field(copy.email, "email", "email", 254);
    const code = field(copy.code, "text", "one-time-code", 6);
    code.pattern = "[0-9]{6}";
    code.inputMode = "numeric";
    function button(label, handler, type = "button") {
      const element = document.createElement("button");
      element.type = type;
      element.className = "paiquan-link-button";
      element.textContent = label;
      if (handler) element.addEventListener("click", handler);
      return element;
    }
    async function operate(action) {
      if (busy || (action !== "logout" && !email.reportValidity())) return;
      busy = true;
      feedback("waiting");
      try {
        const result = await call(action, { email: email.value, code: action === "login" ? code.value : "" });
        if (!result.ok) {
          feedback(Object.hasOwn(copy, result.error) ? result.error : "unavailable");
          if (result.error === "bad_email") window.evoGlass?.shake(email.parentElement);
          else if (result.error === "bad_code" || result.error === "expired" || result.error === "no_code") {
            window.evoGlass?.shake(code.parentElement);
          }
          return;
        }
        if (action === "code") {
          feedback("sent");
          window.evoGlass?.pulse(sendButton);
          code.focus();
        } else {
          code.value = "";
          if (action === "logout") {
            setUser(null);
            await window.evoRecords.clearCloud();
          } else {
            setUser(result.account);
          }
          feedback("");
        }
      } catch {
        feedback("unavailable");
      } finally {
        busy = false;
        if (action === "login" && user) schedule(0);
        else schedule();
      }
    }
    form.className = "evo-sync-form";
    const formActions = document.createElement("div");
    formActions.className = "paiquan-link-actions";
    const sendButton = button(copy.send, () => operate("code"));
    const loginButton = button(copy.login, null, "submit");
    loginButton.classList.add("paiquan-link-primary");
    formActions.append(sendButton, loginButton);
    form.append(formActions);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      operate("login");
    });
    const syncButton = button(copy.sync, () => sync().then(() => { if (status === "done") window.evoGlass?.pulse(syncButton); }));
    syncButton.classList.add("paiquan-link-primary");
    actions.append(syncButton, button(copy.logout, () => operate("logout")));
    card.append(title, description, form, actions, output);
    panel.append(card);
    renderStatus = () => {
      output.textContent = statusTime && status === "done"
        ? copy.done + " · " + statusTime.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : copy[status] || "";
    };
    refreshPanel = () => {
      description.textContent = user?.email || copy.setup;
      form.hidden = user === undefined || !!user;
      actions.hidden = !user;
      renderStatus();
      window.evoGlass?.sync(document.querySelector("#page"), null, null, null, null);
    };
    refreshPanel();
  };

  window.addEventListener("DOMContentLoaded", async () => {
    if (!window.PaiquanAndroid?.accountRequest) return;
    const result = await call("status");
    setUser(result.account);
    if (!result.ok) feedback("unavailable");
    if (user) {
      schedule(0);
    } else if (result.ok) {
      await window.evoRecords.clearCloud().catch(() => feedback("unavailable"));
    }
  });
  document.addEventListener("visibilitychange", () => schedule(document.hidden ? delay : 0));
})();

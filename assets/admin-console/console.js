"use strict";

(function () {
  const BASE = meta("api-base");
  const SIGNIN = meta("signin-url");
  const tabs = ["settings", "offers", "companies", "orders"];
  const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
  const when = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  let settings = null;
  let offers = [];
  let offerFilter = "all";
  let editing = null;
  let companyQuery = "";
  let companyStatus = "all";
  let companyOffset = 0;
  let openCompany = null;
  let orderStatus = "";
  let orderMethod = "";
  let orderQuery = "";
  let orderCompany = null;
  let orderOffset = 0;
  let searchTimer = 0;

  document.getElementById("tabs").addEventListener("click", function (event) {
    const link = event.target.closest("a");
    if (!link) return;
    event.preventDefault();
    location.hash = link.getAttribute("href");
  });
  window.addEventListener("hashchange", showTab);
  boot();

  async function boot() {
    try {
      const health = await api("GET", "/health");
      if (health && health.version) document.getElementById("version").textContent = health.version;
    } catch (error) {
      /* version is optional */
    }
    try {
      settings = await api("GET", "/admin/billing/settings");
    } catch (error) {
      showGate(error);
      return;
    }
    try {
      const me = await api("GET", "/me");
      if (me && me.email) document.getElementById("who").textContent = me.email;
    } catch (error) {
      /* email is optional once settings loaded */
    }
    document.getElementById("tabs").hidden = false;
    document.getElementById("app").hidden = false;
    if (!tabs.includes(location.hash.slice(1))) location.hash = "#companies";
    else showTab();
  }

  function showGate(error) {
    const gate = document.getElementById("gate");
    gate.hidden = false;
    gate.replaceChildren();
    if (error.status === 401) {
      gate.append(el("p", null, "You are not signed in."));
      if (SIGNIN) {
        const href = SIGNIN + (SIGNIN.includes("?") ? "&" : "?") + "redirect=" + encodeURIComponent(location.href);
        gate.append(el("p", null, el("a", { href: href }, "Sign in")));
      } else {
        gate.append(el("p", null, "Sign in to mRetail in this browser, then reload this page."));
      }
      return;
    }
    if (error.status === 403) {
      gate.append(el("p", null, "This account is not a platform admin."));
      api("GET", "/me")
        .then(function (me) {
          if (me && me.email) gate.append(el("p", null, me.email));
        })
        .catch(function () {});
      return;
    }
    gate.append(el("p", { class: "banner error" }, error.message || "Could not load the console."));
  }

  function sessionLost() {
    const box = document.getElementById("session");
    box.hidden = false;
    box.replaceChildren(el("p", { class: "banner error" }, "You are not signed in."));
    if (SIGNIN) {
      const href = SIGNIN + (SIGNIN.includes("?") ? "&" : "?") + "redirect=" + encodeURIComponent(location.href);
      box.append(el("p", null, el("a", { href: href }, "Sign in")));
    } else {
      box.append(el("p", null, "Sign in to mRetail in this browser, then reload this page."));
    }
  }

  function showTab() {
    const name = tabs.includes(location.hash.slice(1)) ? location.hash.slice(1) : "companies";
    for (const tab of tabs) document.getElementById("tab-" + tab).hidden = tab !== name;
    for (const link of document.querySelectorAll("#tabs a")) {
      link.classList.toggle("current", link.getAttribute("href") === "#" + name);
    }
    if (name === "settings") renderSettings();
    if (name === "offers") loadOffers();
    if (name === "companies") loadCompanies();
    if (name === "orders") loadOrders();
  }

  function renderSettings() {
    const root = document.getElementById("tab-settings");
    root.replaceChildren(el("h2", null, "Settings"));
    if (!settings) return;
    const plan = settings.defaultPlan || {};
    root.append(
      el(
        "div",
        { class: "panel" },
        el("strong", null, plan.planName || "Plan"),
        el("div", null, "Price " + rupees(plan.amountPaise)),
        el("div", null, "Tax " + plan.taxPercent + "%"),
        el("div", null, "Period " + plan.intervalCount + " " + plan.intervalUnit),
      ),
    );
    if (!settings.sellerGstin || !settings.sellerAddress) {
      root.append(el("p", { class: "note" }, "Paid activations and online payments are blocked until the seller GSTIN and address are set."));
    }
    const form = el("form", { id: "settings-form" });
    const banner = el("div", { id: "settings-banner" });
    form.append(banner);
    form.append(check("trialEnabled", "Trial enabled", settings.trialEnabled));
    const days = numberField("trialDays", "Trial days", settings.trialDays, 1, 365);
    form.append(days);
    form.append(
      el("div", null, quick("7 days", function () { days.querySelector("input").value = "7"; markSettings(); }), quick("14 days", function () { days.querySelector("input").value = "14"; markSettings(); })),
    );
    form.append(numberField("gracePeriodDays", "Grace period days", settings.gracePeriodDays, 0, 90));
    form.append(textField("sacCode", "SAC code", settings.sacCode));
    form.append(textField("sellerLegalName", "Seller legal name", settings.sellerLegalName));
    form.append(textField("sellerGstin", "Seller GSTIN", settings.sellerGstin));
    form.append(textField("sellerStateCode", "Seller state code", settings.sellerStateCode));
    form.append(textField("sellerStateName", "Seller state name", settings.sellerStateName));
    form.append(areaField("sellerAddress", "Seller address", settings.sellerAddress));
    const save = el("button", { type: "submit", id: "settings-save", disabled: true }, "Save");
    form.append(save);
    form.addEventListener("input", markSettings);
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      saveSettings(form, save, banner);
    });
    root.append(form);
  }

  function markSettings() {
    const save = document.getElementById("settings-save");
    if (save) save.disabled = Object.keys(settingsPatch()).length === 0;
  }

  function settingsPatch() {
    const form = document.getElementById("settings-form");
    if (!form || !settings) return {};
    const patch = {};
    const trial = form.elements.trialEnabled.checked;
    if (trial !== settings.trialEnabled) patch.trialEnabled = trial;
    putNumber(patch, "trialDays", form.elements.trialDays.value, settings.trialDays);
    putNumber(patch, "gracePeriodDays", form.elements.gracePeriodDays.value, settings.gracePeriodDays);
    putText(patch, "sacCode", form.elements.sacCode.value, settings.sacCode);
    putText(patch, "sellerLegalName", form.elements.sellerLegalName.value, settings.sellerLegalName);
    putText(patch, "sellerGstin", form.elements.sellerGstin.value, settings.sellerGstin);
    putText(patch, "sellerStateCode", form.elements.sellerStateCode.value, settings.sellerStateCode);
    putText(patch, "sellerStateName", form.elements.sellerStateName.value, settings.sellerStateName);
    putText(patch, "sellerAddress", form.elements.sellerAddress.value, settings.sellerAddress);
    return patch;
  }

  async function saveSettings(form, save, banner) {
    const patch = settingsPatch();
    if (Object.keys(patch).length === 0) return;
    save.disabled = true;
    try {
      settings = await api("PATCH", "/admin/billing/settings", patch);
      renderSettings();
      flash(document.getElementById("tab-settings"), "Settings saved.");
    } catch (error) {
      showError(banner, error);
      save.disabled = false;
    }
  }

  async function loadOffers() {
    const root = document.getElementById("tab-offers");
    try {
      offers = await api("GET", "/admin/billing/offers");
      renderOffers();
    } catch (error) {
      root.replaceChildren(el("h2", null, "Offers"), bannerFor(error));
    }
  }

  function renderOffers() {
    const root = document.getElementById("tab-offers");
    root.replaceChildren(el("h2", null, "Offers"));
    const chips = el("div", { class: "chips" });
    for (const name of ["all", "active", "disabled"]) {
      chips.append(
        el("button", { type: "button", class: "chip" + (offerFilter === name ? " on" : ""), onclick: function () { offerFilter = name; renderOffers(); } }, name[0].toUpperCase() + name.slice(1)),
      );
    }
    root.append(chips);
    root.append(el("button", { type: "button", onclick: function () { editing = blankOffer(); renderOffers(); } }, "New offer"));
    if (editing) root.append(offerForm());
    const rows = offers.filter(function (offer) {
      if (offerFilter === "active") return offer.isActive;
      if (offerFilter === "disabled") return !offer.isActive;
      return true;
    });
    const table = el("table");
    table.append(el("thead", null, el("tr", null, ["Name", "Kind", "Code", "Discount", "Window", "Used", "Per business", "First purchase", "Stackable", "Status", ""].map(function (title) { return el("th", null, title); }))));
    const body = el("tbody");
    for (const offer of rows) {
      body.append(
        el(
          "tr",
          null,
          el("td", null, offer.name),
          el("td", null, offer.kind === "coupon" ? "Coupon" : "Seasonal"),
          el("td", null, offer.code || ""),
          el("td", null, discountText(offer)),
          el("td", null, windowText(offer)),
          el("td", null, offer.redemptionCount + " / " + (offer.maxRedemptions == null ? "∞" : offer.maxRedemptions)),
          el("td", null, String(offer.maxPerCompany)),
          el("td", null, offer.firstPurchaseOnly ? "yes" : "no"),
          el("td", null, offer.stackableWithSeasonal ? "yes" : "no"),
          el("td", null, el("span", { class: "badge " + offer.lifecycleStatus }, offer.lifecycleStatus)),
          el(
            "td",
            null,
            el("button", { type: "button", onclick: function () { editing = offer; renderOffers(); } }, "Edit"),
            el("button", { type: "button", onclick: function () { toggleOffer(offer); } }, offer.isActive ? "Disable" : "Enable"),
          ),
        ),
      );
    }
    table.append(body);
    root.append(el("div", { class: "table-wrap" }, table));
  }

  function offerForm() {
    const offer = editing;
    const locked = offer.id && offer.redemptionCount > 0;
    const form = el("form", { class: "panel", id: "offer-form" });
    form.append(el("h2", null, offer.id ? "Edit offer" : "New offer"));
    const banner = el("div");
    form.append(banner);
    if (locked) form.append(el("p", { class: "note" }, "This offer has been used, so its code and discount are locked. Disable it and create a new one to change them."));
    form.append(radios("kind", "Kind", [["seasonal", "Seasonal"], ["coupon", "Coupon"]], offer.kind, Boolean(offer.id)));
    form.append(textField("name", "Name", offer.name));
    form.append(textField("description", "Description", offer.description || ""));
    const code = textField("code", "Code", offer.code || "");
    code.hidden = offer.kind !== "coupon";
    code.querySelector("input").disabled = locked;
    code.querySelector("input").addEventListener("input", function (event) {
      event.target.value = event.target.value.toUpperCase();
    });
    form.append(code);
    form.append(radios("discountType", "Discount", [["percent", "Percent"], ["flat", "Flat"]], offer.discountType, locked));
    const percent = numberField("discountPercent", "Percent", offer.discountPercent == null ? "" : offer.discountPercent, 0.01, 100);
    percent.querySelector("input").step = "0.01";
    percent.querySelector("input").disabled = locked;
    const cap = textField("maxDiscount", "Max discount ₹", offer.maxDiscountPaise == null ? "" : String(offer.maxDiscountPaise / 100));
    cap.querySelector("input").disabled = locked;
    const flat = textField("discountAmount", "Amount off ₹", offer.discountAmountPaise == null ? "" : String(offer.discountAmountPaise / 100));
    flat.querySelector("input").disabled = locked;
    form.append(percent, cap, flat);
    form.append(textField("startsAt", "Starts", toLocal(offer.startsAt), "datetime-local"));
    form.append(textField("endsAt", "Ends", toLocal(offer.endsAt), "datetime-local"));
    form.append(textField("maxRedemptions", "Max redemptions", offer.maxRedemptions == null ? "" : String(offer.maxRedemptions)));
    form.append(numberField("maxPerCompany", "Max per business", offer.maxPerCompany || 1, 1, 1000));
    form.append(el("p", { class: "help" }, "1 means a business can use this offer once, so it will not apply to renewals."));
    form.append(check("firstPurchaseOnly", "First purchase only", offer.firstPurchaseOnly));
    const stack = check("stackableWithSeasonal", "Stackable with seasonal", offer.stackableWithSeasonal);
    stack.hidden = offer.kind !== "coupon";
    form.append(stack);
    form.append(check("isActive", "Active", offer.isActive !== false));
    const save = el("button", { type: "submit" }, "Save offer");
    form.append(save, el("button", { type: "button", onclick: function () { editing = null; renderOffers(); } }, "Cancel"));
    form.addEventListener("change", function () {
      const kind = form.elements.kind.value;
      code.hidden = kind !== "coupon";
      stack.hidden = kind !== "coupon";
      const type = form.elements.discountType.value;
      percent.hidden = type !== "percent";
      cap.hidden = type !== "percent";
      flat.hidden = type !== "flat";
    });
    form.elements.discountType.value = offer.discountType;
    percent.hidden = offer.discountType !== "percent";
    cap.hidden = offer.discountType !== "percent";
    flat.hidden = offer.discountType !== "flat";
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      saveOffer(form, save, banner);
    });
    return form;
  }

  async function saveOffer(form, save, banner) {
    let body;
    try {
      body = offerBody(form);
    } catch (error) {
      showError(banner, error);
      return;
    }
    save.disabled = true;
    try {
      if (editing.id) await api("PATCH", "/admin/billing/offers/" + editing.id, body);
      else await api("POST", "/admin/billing/offers", body);
      editing = null;
      await loadOffers();
      flash(document.getElementById("tab-offers"), "Offer saved.");
    } catch (error) {
      showError(banner, error);
      save.disabled = false;
    }
  }

  function offerBody(form) {
    const kind = form.elements.kind.value;
    const discountType = form.elements.discountType.value;
    const body = {
      kind: kind,
      name: form.elements.name.value.trim(),
      description: form.elements.description.value.trim(),
      discountType: discountType,
      discountPercent: null,
      discountAmountPaise: null,
      maxDiscountPaise: null,
      startsAt: stamp(form.elements.startsAt.value),
      endsAt: stamp(form.elements.endsAt.value),
      maxRedemptions: form.elements.maxRedemptions.value.trim() === "" ? null : whole(form.elements.maxRedemptions.value, "Max redemptions"),
      maxPerCompany: whole(form.elements.maxPerCompany.value, "Max per business"),
      firstPurchaseOnly: form.elements.firstPurchaseOnly.checked,
      stackableWithSeasonal: kind === "coupon" && form.elements.stackableWithSeasonal.checked,
      isActive: form.elements.isActive.checked,
    };
    if (kind === "coupon") body.code = form.elements.code.value.trim().toUpperCase();
    if (discountType === "percent") {
      body.discountPercent = Number(form.elements.discountPercent.value);
      if (form.elements.maxDiscount.value.trim() !== "") body.maxDiscountPaise = paise(form.elements.maxDiscount.value, "Max discount");
    } else {
      body.discountAmountPaise = paise(form.elements.discountAmount.value, "Amount off");
    }
    if (!editing.id) return body;
    const patch = {};
    const current = editing;
    if (body.name !== current.name) patch.name = body.name;
    if (body.description !== (current.description || "")) patch.description = body.description;
    if (kind === "coupon" && body.code !== current.code) patch.code = body.code;
    if (body.discountType !== current.discountType) patch.discountType = body.discountType;
    if (body.discountPercent !== current.discountPercent) patch.discountPercent = body.discountPercent;
    if (body.discountAmountPaise !== current.discountAmountPaise) patch.discountAmountPaise = body.discountAmountPaise;
    if (body.maxDiscountPaise !== current.maxDiscountPaise) patch.maxDiscountPaise = body.maxDiscountPaise;
    if (!sameInstant(body.startsAt, current.startsAt)) patch.startsAt = body.startsAt;
    if (!sameInstant(body.endsAt, current.endsAt)) patch.endsAt = body.endsAt;
    if (body.maxRedemptions !== current.maxRedemptions) patch.maxRedemptions = body.maxRedemptions;
    if (body.maxPerCompany !== current.maxPerCompany) patch.maxPerCompany = body.maxPerCompany;
    if (body.firstPurchaseOnly !== current.firstPurchaseOnly) patch.firstPurchaseOnly = body.firstPurchaseOnly;
    if (body.stackableWithSeasonal !== current.stackableWithSeasonal) patch.stackableWithSeasonal = body.stackableWithSeasonal;
    if (body.isActive !== current.isActive) patch.isActive = body.isActive;
    if (Object.keys(patch).length === 0) throw new Error("No fields to update");
    return patch;
  }

  async function toggleOffer(offer) {
    if (offer.isActive && offer.redemptionCount > 0 && !confirm("Disable " + offer.name + "? It has been used " + offer.redemptionCount + " time(s).")) return;
    try {
      await api("PATCH", "/admin/billing/offers/" + offer.id, { isActive: !offer.isActive });
      await loadOffers();
    } catch (error) {
      const root = document.getElementById("tab-offers");
      root.prepend(bannerFor(error));
    }
  }

  async function loadCompanies() {
    const root = document.getElementById("tab-companies");
    const params = new URLSearchParams({ limit: "50", offset: String(companyOffset) });
    if (companyQuery) params.set("q", companyQuery);
    if (companyStatus !== "all") params.set("status", companyStatus);
    try {
      const page = await api("GET", "/admin/billing/companies?" + params.toString());
      renderCompanies(page);
    } catch (error) {
      root.replaceChildren(el("h2", null, "Companies"), bannerFor(error));
    }
  }

  function renderCompanies(page) {
    const root = document.getElementById("tab-companies");
    const refocus = typingIn("company-search");
    root.replaceChildren(el("h2", null, "Companies"));
    const search = el("input", { type: "search", id: "company-search", value: companyQuery, placeholder: "Name, GSTIN or owner email" });
    search.addEventListener("input", function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        companyQuery = search.value.trim();
        companyOffset = 0;
        loadCompanies();
      }, 300);
    });
    const status = el("select");
    for (const value of ["all", "trialing", "active", "expired", "none"]) {
      status.append(el("option", { value: value, selected: companyStatus === value }, value === "all" ? "All" : value[0].toUpperCase() + value.slice(1)));
    }
    status.addEventListener("change", function () {
      companyStatus = status.value;
      companyOffset = 0;
      loadCompanies();
    });
    root.append(el("div", { class: "row" }, search, status));
    refocus(search);
    const table = el("table");
    table.append(el("thead", null, el("tr", null, ["Business", "GSTIN", "State", "Owner", "Status", "Plan", "Ends", "Paid orders", ""].map(function (title) { return el("th", null, title); }))));
    const body = el("tbody");
    for (const company of page.items) {
      const billing = company.billing || {};
      const owner = company.owner ? (company.owner.fullName || "") + " " + (company.owner.email || "") : "no owner";
      const ends = billing.endsAt ? ist(billing.endsAt) + " (" + billing.daysRemaining + " days)" : "";
      body.append(
        el(
          "tr",
          null,
          el("td", null, company.legalName),
          el("td", null, company.gstin),
          el("td", null, company.stateCode),
          el("td", null, owner.trim()),
          el(
            "td",
            null,
            el("span", { class: "badge " + billing.status }, billing.status),
            billing.readOnly ? el("span", { class: "muted" }, " read only") : null,
            billing.inGracePeriod ? el("span", { class: "muted" }, " in grace") : null,
          ),
          el("td", null, billing.planName || ""),
          el("td", null, ends),
          el("td", null, String(company.paidOrders)),
          el(
            "td",
            null,
            el("button", { type: "button", onclick: function () { openCompany = openCompany === company.id ? null : company.id; renderCompanies(page); } }, "Activate"),
            el("button", { type: "button", onclick: function () { cancelCompany(company); } }, "Cancel"),
            el("button", { type: "button", onclick: function () { orderCompany = { id: company.id, name: company.legalName }; orderStatus = ""; orderMethod = ""; orderQuery = ""; orderOffset = 0; location.hash = "#orders"; } }, "Orders"),
          ),
        ),
      );
      if (openCompany === company.id) body.append(el("tr", null, el("td", { colspan: "9" }, activatePanel(company))));
    }
    table.append(body);
    root.append(el("div", { class: "table-wrap" }, table), pager(page, function (next) { companyOffset = next; loadCompanies(); }));
  }

  function activatePanel(company) {
    const plan = (settings && settings.defaultPlan) || {};
    const total = planTotal(plan);
    const form = el("form", { class: "panel" });
    const banner = el("div");
    form.append(banner);
    form.append(radios("mode", "Mode", [["paid", "Paid"], ["comp", "Complimentary"]], "paid", false));
    const amount = textField("amount", "Amount ₹, GST inclusive", total == null ? "" : String(total / 100));
    form.append(amount);
    const days = textField("durationDays", "Duration days", "");
    form.append(days, el("div", null, quick("30", function () { days.querySelector("input").value = "30"; }), quick("365", function () { days.querySelector("input").value = "365"; })));
    form.append(textField("manualReference", "UTR / cheque no", ""));
    form.append(textField("note", "Note", ""));
    form.append(el("p", { class: "help" }, "Extends from the current end date if the business is already active or trialing."));
    const save = el("button", { type: "submit" }, "Activate");
    form.append(save);
    form.addEventListener("change", function () {
      amount.hidden = form.elements.mode.value !== "paid";
    });
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      activateCompany(company, form, save, banner);
    });
    return form;
  }

  async function activateCompany(company, form, save, banner) {
    const paid = form.elements.mode.value === "paid";
    const days = form.elements.durationDays.value.trim();
    let body = {};
    try {
      if (paid) body.amountPaidPaise = paise(form.elements.amount.value, "Amount");
      else body.waivePayment = true;
      if (days !== "") body.durationDays = whole(days, "Duration days");
      if (form.elements.manualReference.value.trim()) body.manualReference = form.elements.manualReference.value.trim();
      if (form.elements.note.value.trim()) body.note = form.elements.note.value.trim();
    } catch (error) {
      showError(banner, error);
      return;
    }
    const span = days === "" ? "1 year" : days + " days";
    const question = paid
      ? "Activate " + company.legalName + " for " + span + ", paid " + money.format(body.amountPaidPaise / 100) + " incl. GST?"
      : "Activate " + company.legalName + " for " + span + ", complimentary?";
    if (!confirm(question)) return;
    save.disabled = true;
    try {
      const result = await api("POST", "/admin/billing/companies/" + company.id + "/activate", body);
      openCompany = null;
      await loadCompanies();
      const root = document.getElementById("tab-companies");
      const invoice = result.order && result.order.invoiceNo;
      const line = el("p", { class: "banner ok" }, invoice ? "Activated. Invoice " + invoice + " " : "Activated.");
      if (invoice) line.append(el("a", { href: BASE + "/admin/billing/orders/" + result.order.id + "/invoice.pdf", target: "_blank", rel: "noopener" }, "PDF"));
      root.prepend(line);
    } catch (error) {
      showError(banner, error);
      save.disabled = false;
    }
  }

  async function cancelCompany(company) {
    const note = prompt("Optional note for cancelling " + company.legalName, "");
    if (note === null) return;
    if (!confirm("Cancel all current periods for " + company.legalName + "? It becomes read-only now.")) return;
    try {
      const result = await api("POST", "/admin/billing/companies/" + company.id + "/cancel", note.trim() ? { note: note.trim() } : {});
      await loadCompanies();
      flash(document.getElementById("tab-companies"), "Cancelled " + result.cancelled + " period(s).");
    } catch (error) {
      document.getElementById("tab-companies").prepend(bannerFor(error));
    }
  }

  async function loadOrders() {
    const root = document.getElementById("tab-orders");
    const params = new URLSearchParams({ limit: "50", offset: String(orderOffset) });
    if (orderStatus) params.set("status", orderStatus);
    if (orderMethod) params.set("paymentMethod", orderMethod);
    if (orderQuery) params.set("q", orderQuery);
    if (orderCompany) params.set("companyId", orderCompany.id);
    try {
      const page = await api("GET", "/admin/billing/orders?" + params.toString());
      renderOrders(page);
    } catch (error) {
      root.replaceChildren(el("h2", null, "Orders"), bannerFor(error));
    }
  }

  function renderOrders(page) {
    const root = document.getElementById("tab-orders");
    const refocus = typingIn("order-search");
    root.replaceChildren(el("h2", null, "Orders"));
    const status = selectOf(["", "created", "paid", "failed", "refunded", "cancelled"], orderStatus, "Any status");
    status.addEventListener("change", function () { orderStatus = status.value; orderOffset = 0; loadOrders(); });
    const method = selectOf(["", "razorpay", "manual", "free_coupon"], orderMethod, "Any method");
    method.addEventListener("change", function () { orderMethod = method.value; orderOffset = 0; loadOrders(); });
    const search = el("input", { type: "search", id: "order-search", value: orderQuery, placeholder: "Invoice, buyer, Razorpay id or reference" });
    search.addEventListener("input", function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        orderQuery = search.value.trim();
        orderOffset = 0;
        loadOrders();
      }, 300);
    });
    root.append(el("div", { class: "row" }, status, method, search));
    refocus(search);
    if (orderCompany) {
      root.append(
        el("button", { type: "button", class: "chip on", onclick: function () { orderCompany = null; orderOffset = 0; loadOrders(); } }, "company: " + orderCompany.name + " ×"),
      );
    }
    const table = el("table");
    table.append(el("thead", null, el("tr", null, ["Created", "Invoice", "Buyer", "Method", "Status", "Base", "Discounts", "Taxable", "Tax", "Total", "Period", "Reference", ""].map(function (title) { return el("th", null, title); }))));
    const body = el("tbody");
    for (const order of page.items) {
      const buyer = order.buyer || {};
      const tax = order.supplyType === "inter" ? "IGST " + rupees(order.igstPaise) : "CGST " + rupees(order.cgstPaise) + " + SGST " + rupees(order.sgstPaise);
      const discount = discountBits(order);
      const period = order.periodStartsAt ? ist(order.periodStartsAt) + " to " + ist(order.periodEndsAt) : "";
      const reference = order.razorpayPaymentId || order.manualReference || "";
      body.append(
        el(
          "tr",
          null,
          el("td", null, ist(order.createdAt)),
          el("td", null, order.invoiceNo || ""),
          el("td", null, (buyer.legalName || "") + (buyer.gstin ? " " + buyer.gstin : "")),
          el("td", null, order.paymentMethod),
          el("td", null, el("span", { class: "badge " + order.status }, order.status)),
          el("td", null, rupees(order.baseAmountPaise)),
          el("td", null, discount),
          el("td", null, rupees(order.taxableAmountPaise)),
          el("td", null, tax),
          el("td", null, rupees(order.totalAmountPaise)),
          el("td", null, period),
          el("td", null, reference),
          el("td", null, order.invoiceNo ? el("a", { href: BASE + "/admin/billing/orders/" + order.id + "/invoice.pdf", target: "_blank", rel: "noopener" }, "PDF") : ""),
        ),
      );
    }
    table.append(body);
    root.append(el("div", { class: "table-wrap" }, table), pager(page, function (next) { orderOffset = next; loadOrders(); }));
  }

  function pager(page, go) {
    const start = page.total === 0 ? 0 : page.offset + 1;
    const end = Math.min(page.offset + page.limit, page.total);
    const box = el("div", { class: "row" }, el("span", null, start + "–" + end + " of " + page.total));
    box.append(el("button", { type: "button", disabled: page.offset <= 0, onclick: function () { go(Math.max(0, page.offset - page.limit)); } }, "Prev"));
    box.append(el("button", { type: "button", disabled: page.offset + page.limit >= page.total, onclick: function () { go(page.offset + page.limit); } }, "Next"));
    return box;
  }

  async function api(method, path, body) {
    const write = method !== "GET";
    const response = await fetch(BASE + path, {
      method: method,
      credentials: "same-origin",
      headers: write ? { "Content-Type": "application/json" } : {},
      body: write ? JSON.stringify(body || {}) : undefined,
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (error) { data = null; }
    if (!response.ok) {
      const message = data && data.message ? (Array.isArray(data.message) ? data.message.join("; ") : data.message) : "Request failed";
      const error = new Error(message);
      error.status = response.status;
      if (response.status === 401 && !document.getElementById("app").hidden) sessionLost();
      throw error;
    }
    return data;
  }

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const value = attrs[key];
        if (value === null || value === undefined || value === false) continue;
        if (key === "class") node.className = value;
        else if (key.slice(0, 2) === "on" && typeof value === "function") node.addEventListener(key.slice(2), value);
        else if (key === "checked" || key === "disabled" || key === "selected" || key === "hidden") node[key] = Boolean(value);
        else node.setAttribute(key, String(value));
      }
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function textField(name, label, value, type) {
    return el("label", null, el("span", null, label), el("input", { name: name, type: type || "text", value: value == null ? "" : value }));
  }
  function numberField(name, label, value, min, max) {
    return el("label", null, el("span", null, label), el("input", { name: name, type: "number", value: value, min: min, max: max }));
  }
  function areaField(name, label, value) {
    return el("label", null, el("span", null, label), el("textarea", { name: name }, value || ""));
  }
  function check(name, label, on) {
    return el("label", null, el("input", { name: name, type: "checkbox", checked: on }), " " + label);
  }
  function radios(name, label, options, current, locked) {
    const box = el("fieldset", null, el("legend", null, label));
    for (const option of options) {
      box.append(el("label", null, el("input", { type: "radio", name: name, value: option[0], checked: current === option[0], disabled: locked }), " " + option[1]));
    }
    return box;
  }
  function quick(label, click) {
    return el("button", { type: "button", onclick: click }, label);
  }
  function selectOf(values, current, anyLabel) {
    const select = el("select");
    for (const value of values) select.append(el("option", { value: value, selected: current === value }, value || anyLabel));
    return select;
  }
  function putText(patch, key, value, current) {
    if (value.trim() !== String(current ?? "")) patch[key] = value.trim();
  }
  function putNumber(patch, key, value, current) {
    if (Number(value) !== Number(current)) patch[key] = Number(value);
  }
  function rupees(paise) {
    return money.format((Number(paise) || 0) / 100);
  }
  function paise(value, label) {
    if (String(value).trim() === "" || !Number.isFinite(Number(value)) || Number(value) < 0) throw new Error(label + " must be a rupee amount");
    return Math.round(Number(value) * 100);
  }
  function whole(value, label) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1) throw new Error(label + " must be a whole number");
    return number;
  }
  function ist(value) {
    return value ? when.format(new Date(value)) : "";
  }
  function stamp(value) {
    return value ? value + ":00+05:30" : null;
  }
  function toLocal(iso) {
    if (!iso) return "";
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(iso));
    const get = function (type) { return parts.find(function (part) { return part.type === type; }).value; };
    const hour = get("hour") === "24" ? "00" : get("hour");
    return get("year") + "-" + get("month") + "-" + get("day") + "T" + hour + ":" + get("minute");
  }
  function sameInstant(left, right) {
    if (!left && !right) return true;
    if (!left || !right) return false;
    return new Date(left).getTime() === new Date(right).getTime();
  }
  function discountText(offer) {
    if (offer.discountType === "flat") return rupees(offer.discountAmountPaise) + " off";
    return offer.discountPercent + "%" + (offer.maxDiscountPaise ? " max " + rupees(offer.maxDiscountPaise) : "");
  }
  function windowText(offer) {
    if (!offer.startsAt && !offer.endsAt) return "always";
    return (offer.startsAt ? ist(offer.startsAt) : "now") + " to " + (offer.endsAt ? ist(offer.endsAt) : "open");
  }
  function discountBits(order) {
    const bits = [];
    if (order.seasonalDiscountPaise) bits.push(rupees(order.seasonalDiscountPaise) + (order.seasonalOfferName ? " " + order.seasonalOfferName : ""));
    if (order.couponDiscountPaise) bits.push(rupees(order.couponDiscountPaise) + (order.couponCode ? " " + order.couponCode : ""));
    return bits.join(", ");
  }
  function planTotal(plan) {
    if (!plan || plan.amountPaise == null) return null;
    return plan.amountPaise + Math.round((plan.amountPaise * plan.taxPercent) / 100);
  }
  function blankOffer() {
    return { kind: "coupon", name: "", description: "", code: "", discountType: "percent", discountPercent: "", discountAmountPaise: null, maxDiscountPaise: null, startsAt: null, endsAt: null, maxRedemptions: null, maxPerCompany: 1, firstPurchaseOnly: false, stackableWithSeasonal: false, isActive: true, redemptionCount: 0 };
  }
  function showError(banner, error) {
    banner.replaceChildren(el("p", { class: "banner error" }, error.message || "Request failed"));
  }
  function bannerFor(error) {
    return el("p", { class: "banner error" }, error.message || "Request failed");
  }
  function flash(root, text) {
    root.prepend(el("p", { class: "banner ok" }, text));
  }
  function typingIn(id) {
    const old = document.getElementById(id);
    const caret = old && document.activeElement === old ? old.selectionStart : null;
    return function (input) {
      if (caret === null) return;
      input.focus();
      input.setSelectionRange(caret, caret);
    };
  }
  function meta(name) {
    const node = document.querySelector('meta[name="' + name + '"]');
    return node ? node.content : "";
  }
})();

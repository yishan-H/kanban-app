(function () {
  var CATS = {
    out: ["餐飲", "交通", "購物", "居住", "娛樂", "其他"],
    in: ["薪資", "獎金", "其他"]
  };
  var PIE_COLORS = [
    "var(--caramel)",
    "var(--ice)",
    "var(--line)",
    "var(--out)",
    "#e8c29d",
    "#b8d2d3"
  ];
  var SUPABASE_URL = "https://vpdviztlvzsnpyqcvbdl.supabase.co";
  var SUPABASE_PUBLISHABLE_KEY = "sb_publishable_wIMWiltiFxQcOqDdu916Yw_rcIhpQsL";
  var type = "out";
  var items = [];
  var currentUser = null;
  var authInitialized = false;
  var loadVersion = 0;
  var budgetEditing = false;
  var budgetMessage = "";
  var budgetState = { month: "", status: "idle", amount: null };
  var budgetRequestId = 0;
  var budgetBusy = false;
  var $ = function (id) {
    return document.getElementById(id);
  };

  function today() {
    var date = new Date();
    return date.getFullYear() + "-" + ("0" + (date.getMonth() + 1)).slice(-2) + "-" + ("0" + date.getDate()).slice(-2);
  }

  function updateDateDisplay() {
    var match = $("date").value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    $("dateDisplay").textContent = match
      ? match[1] + "年" + Number(match[2]) + "月" + Number(match[3]) + "日"
      : "選擇日期";
  }

  function money(amount) {
    return "$" + Math.round(amount).toLocaleString("zh-TW");
  }

  function budgetMoney(amount) {
    var formattedAmount = Math.abs(amount).toLocaleString("zh-TW", {
      maximumFractionDigits: 2
    });
    return (amount < 0 ? "-" : "") + "NT$" + formattedAmount;
  }

  function budgetPercentage(value) {
    return (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, "") + "%";
  }

  function esc(value) {
    return String(value).replace(/[&<>"]/g, function (character) {
      return {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;"
      }[character];
    });
  }

  function fillCats() {
    $("cat").innerHTML = CATS[type].map(function (category) {
      return '<option value="' + esc(category) + '">' + esc(category) + "</option>";
    }).join("");
  }

  function budgetKey(month) {
    return "accounting-budget:" + month;
  }

  function migrationMarker(userId, month) {
    return "accounting-budget-cloud-migrated:" + userId + ":" + month;
  }

  function activeBudgetRequest(user, version, requestId, month) {
    return currentUser && currentUser.id === user.id &&
      loadVersion === version && budgetRequestId === requestId &&
      $("m").value === month;
  }

  async function loadBudget(month) {
    if (!currentUser || !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)) return;
    var user = currentUser;
    var version = loadVersion;
    var requestId = ++budgetRequestId;
    budgetState = { month: month, status: "loading", amount: null };
    render();
    try {
      var result = await db.from("monthly_budgets")
        .select("amount").eq("user_id", user.id).eq("month", month).maybeSingle();
      if (!activeBudgetRequest(user, version, requestId, month)) return;
      if (result.error) throw result.error;
      var row = result.data;
      // Migrate only when cloud is empty, and only once for this user/month/device.
      var marker = migrationMarker(user.id, month);
      if (!row) {
        var oldValue = null;
        var alreadyMigrated = false;
        try {
          oldValue = window.localStorage.getItem(budgetKey(month));
          alreadyMigrated = window.localStorage.getItem(marker) === "1";
        } catch (storageError) {
          // Cloud remains usable even if browser storage is disabled.
        }
        var oldAmount = Number(oldValue);
        if (!alreadyMigrated && oldValue !== null && Number.isFinite(oldAmount) && oldAmount > 0) {
          var inserted = await db.from("monthly_budgets")
            .upsert({ user_id: user.id, month: month, amount: oldAmount },
              { onConflict: "user_id,month", ignoreDuplicates: true });
          if (!activeBudgetRequest(user, version, requestId, month)) return;
          if (inserted.error) throw inserted.error;
          var refreshed = await db.from("monthly_budgets")
            .select("amount").eq("user_id", user.id).eq("month", month).maybeSingle();
          if (!activeBudgetRequest(user, version, requestId, month)) return;
          if (refreshed.error) throw refreshed.error;
          row = refreshed.data;
        }
      }
      var amount = row ? Number(row.amount) : null;
      if (row && (!Number.isFinite(amount) || amount <= 0)) {
        throw new Error("雲端預算金額無效，請檢查資料表。 ");
      }
      // Preserve the original local value as a backup; marker prevents resurrection after deletion.
      if (row) {
        try { window.localStorage.setItem(marker, "1"); } catch (storageError) {}
      }
      budgetState = { month: month, status: "ready", amount: amount };
      budgetMessage = "";
    } catch (error) {
      if (!activeBudgetRequest(user, version, requestId, month)) return;
      budgetState = { month: month, status: "error", amount: null };
      budgetMessage = "雲端預算載入失敗：" + (error.message || "請檢查網路後重試");
    }
    render();
  }

  async function saveBudget(month, amount) {
    if (budgetBusy || !currentUser || budgetState.month !== month || budgetState.status !== "ready") return;
    var user = currentUser;
    var version = loadVersion;
    budgetBusy = true;
    var controls = $("budgetContent").querySelectorAll("button, input");
    controls.forEach(function (element) { element.disabled = true; });
    try {
      var result;
      if (amount === 0) {
        result = await db.from("monthly_budgets").delete()
          .eq("user_id", user.id).eq("month", month);
      } else {
        result = await db.from("monthly_budgets")
          .upsert({ user_id: user.id, month: month, amount: amount },
            { onConflict: "user_id,month" });
      }
      if (result.error) throw result.error;
      if (!currentUser || currentUser.id !== user.id || version !== loadVersion) return;
      try { window.localStorage.setItem(migrationMarker(user.id, month), "1"); } catch (storageError) {}
      if ($("m").value === month) {
        budgetState = { month: month, status: "ready", amount: amount === 0 ? null : amount };
        budgetEditing = false;
        budgetMessage = "";
        render();
      }
    } catch (error) {
      if (currentUser && currentUser.id === user.id && version === loadVersion && $("m").value === month) {
        var msg = $("budgetMessage");
        if (msg) msg.textContent = "雲端預算儲存失敗，原資料未變更：" + (error.message || "請稍後再試");
      }
    } finally {
      budgetBusy = false;
      if (currentUser && currentUser.id === user.id && version === loadVersion && $("m").value === month) {
        $("budgetContent").querySelectorAll("button, input").forEach(function (element) { element.disabled = false; });
      }
    }
  }

  function renderBudget(month, expenses) {
    if (currentUser && budgetState.month !== month) {
      loadBudget(month);
      return;
    }
    if (currentUser && budgetState.status !== "ready") {
      $("budgetContent").innerHTML = '<p class="budget-message" role="status">' +
        esc(budgetState.status === "loading" ? "正在載入雲端預算…" : budgetMessage) + '</p>' +
        (budgetState.status === "error" ? '<button class="secondary" type="button" data-budget-action="retry">重新載入</button>' : "");
      return;
    }
    var budget = budgetState.amount;
    var message = budgetMessage;

    var messageHtml = '<p id="budgetMessage" class="budget-message" role="status" aria-live="polite">' + esc(message) + "</p>";
    if (budgetEditing) {
      var clearButton = budget !== null
        ? '<button class="secondary" type="button" data-budget-action="clear">清除預算</button>'
        : "";
      $("budgetContent").innerHTML =
        '<form id="budgetForm" class="budget-form" novalidate>' +
          '<label for="budgetAmount">本月預算金額</label>' +
          '<div class="budget-input-row"><span aria-hidden="true">NT$</span><input id="budgetAmount" name="budgetAmount" type="number" inputmode="decimal" min="0" step="any" value="' + (budget === null ? "" : String(budget)) + '"></div>' +
          '<div class="budget-actions">' +
            '<button class="add" type="submit">儲存預算</button>' +
            '<button class="secondary" type="button" data-budget-action="cancel">取消</button>' +
            clearButton +
          '</div>' +
          messageHtml +
        '</form>';
      return;
    }

    if (budget === null) {
      $("budgetContent").innerHTML =
        '<div class="budget-empty"><span>尚未設定本月預算</span><button class="secondary" type="button" data-budget-action="edit">設定預算</button></div>' +
        messageHtml;
      return;
    }

    var percentage = expenses / budget * 100;
    var progress = Math.min(100, Math.max(0, percentage));
    var level = percentage >= 100 ? "over" : percentage >= 80 ? "warning" : "normal";
    var remaining = budget - expenses;
    var overrunMessage = expenses > budget
      ? '<p class="budget-overrun">已超出預算 ' + budgetMoney(expenses - budget) + "</p>"
      : "";

    $("budgetContent").innerHTML =
      '<div class="budget-state budget-state--' + level + '">' +
        '<div class="budget-metrics">' +
          '<div class="budget-metric"><span class="budget-metric-label">本月預算</span><strong class="budget-metric-value">' + budgetMoney(budget) + '</strong></div>' +
          '<div class="budget-metric"><span class="budget-metric-label">已支出</span><strong class="budget-metric-value">' + budgetMoney(expenses) + '</strong></div>' +
          '<div class="budget-metric"><span class="budget-metric-label">剩餘預算</span><strong class="budget-metric-value">' + budgetMoney(remaining) + '</strong></div>' +
          '<div class="budget-metric budget-metric--usage"><span class="budget-metric-label">使用率</span><strong class="budget-metric-value">' + budgetPercentage(percentage) + '</strong></div>' +
        '</div>' +
        '<div class="budget-progress budget-progress--' + level + '" role="progressbar" aria-label="預算使用率" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + progress + '" aria-valuetext="' + budgetPercentage(percentage) + '">' +
          '<span class="budget-progress-fill" style="width:' + progress + '%"></span>' +
        '</div>' +
        overrunMessage +
        '<div class="budget-controls">' +
          '<button class="secondary" type="button" data-budget-action="edit">修改預算</button>' +
          '<button class="secondary" type="button" data-budget-action="clear">清除預算</button>' +
        '</div>' +
        messageHtml +
      '</div>';
  }

  function previousMonthKey(month) {
    var match = /^(\d{4})-(\d{2})$/.exec(month);
    if (!match) {
      return "";
    }

    var year = Number(match[1]);
    var monthNumber = Number(match[2]);
    if (monthNumber < 1 || monthNumber > 12) {
      return "";
    }
    if (monthNumber === 1) {
      return (year - 1) + "-12";
    }
    return year + "-" + ("0" + (monthNumber - 1)).slice(-2);
  }

  function renderMonthlyReport(month, rows, income, expenses, balance, categories) {
    var monthMatch = /^(\d{4})-(\d{2})$/.exec(month);
    $("monthlyReportTitle").textContent = monthMatch
      ? Number(monthMatch[1]) + "年" + Number(monthMatch[2]) + "月 月報"
      : "月報";

    var previousMonth = previousMonthKey(month);
    var previousExpenses = 0;
    if (previousMonth) {
      items.forEach(function (item) {
        if (item.date.slice(0, 7) === previousMonth && item.type === "out") {
          previousExpenses += item.amount;
        }
      });
    }

    var comparison = "上月無支出資料";
    var comparisonStatus = "no-data";
    if (previousExpenses > 0) {
      if (expenses > previousExpenses) {
        comparison = "較上月增加 " + budgetPercentage((expenses - previousExpenses) / previousExpenses * 100);
        comparisonStatus = "increase";
      } else if (expenses < previousExpenses) {
        comparison = "較上月減少 " + budgetPercentage((previousExpenses - expenses) / previousExpenses * 100);
        comparisonStatus = "decrease";
      } else {
        comparison = "與上月持平";
        comparisonStatus = "same";
      }
    }

    var topCategory = categories.length
      ? '<strong>' + esc(categories[0].name) + " " + money(categories[0].amount) + "</strong>"
      : "<strong>本月尚無支出</strong>";

    $("monthlyReportContent").innerHTML =
      '<div class="monthly-report-grid">' +
        '<div class="monthly-report-metric monthly-report-metric--income"><span class="monthly-report-metric-label">本月總收入</span><strong class="monthly-report-metric-value">' + money(income) + "</strong></div>" +
        '<div class="monthly-report-metric monthly-report-metric--expense"><span class="monthly-report-metric-label">本月總支出</span><strong class="monthly-report-metric-value">' + money(expenses) + "</strong></div>" +
        '<div class="monthly-report-metric"><span class="monthly-report-metric-label">本月結餘</span><strong class="monthly-report-metric-value">' + (balance < 0 ? "-" : "") + money(Math.abs(balance)) + "</strong></div>" +
        '<div class="monthly-report-metric"><span class="monthly-report-metric-label">本月交易筆數</span><strong class="monthly-report-metric-value">' + rows.length + " 筆</strong></div>" +
      '</div>' +
      '<div class="monthly-report-highlight"><span>最大支出分類</span>' + topCategory + "</div>" +
      '<div class="monthly-report-comparison monthly-report-comparison--' + comparisonStatus + '"><span>與上月比較</span><strong>' + esc(comparison) + "</strong></div>";
  }

  function setType(newType) {
    type = newType;
    $("tOut").setAttribute("aria-pressed", type === "out");
    $("tIn").setAttribute("aria-pressed", type === "in");
    fillCats();
  }

  function render() {
    var month = $("m").value;
    var rows = items.filter(function (item) {
      return item.date.slice(0, 7) === month;
    }).sort(function (a, b) {
      if (a.date !== b.date) {
        return a.date < b.date ? 1 : -1;
      }
      return String(b.created_at || b.id).localeCompare(String(a.created_at || a.id));
    });
    var income = 0;
    var expenses = 0;
    var byCategory = {};

    rows.forEach(function (item) {
      if (item.type === "in") {
        income += item.amount;
      } else if (item.type === "out") {
        expenses += item.amount;
        byCategory[item.category] = (byCategory[item.category] || 0) + item.amount;
      }
    });

    var balance = income - expenses;
    $("bal").textContent = (balance < 0 ? "-" : "") + money(Math.abs(balance));
    $("sin").textContent = money(income);
    $("sout").textContent = money(expenses);
    renderBudget(month, expenses);

    var categories = Object.keys(byCategory).map(function (category) {
      return {
        name: category,
        amount: byCategory[category]
      };
    }).filter(function (category) {
      return category.amount > 0;
    }).sort(function (a, b) {
      return b.amount - a.amount || a.name.localeCompare(b.name);
    });
    if (expenses > 0 && categories.length) {
      var consumed = 0;
      var gradientStops = [];
      categories.forEach(function (category, index) {
        var start = consumed;
        var end = index === categories.length - 1
          ? 100
          : start + (category.amount / expenses * 100);
        category.color = PIE_COLORS[index % PIE_COLORS.length];
        category.percentage = category.amount / expenses * 100;
        gradientStops.push(category.color + " " + start + "% " + end + "%");
        consumed = end;
      });

      $("cats").innerHTML =
        '<div class="expense-chart">' +
          '<div class="expense-pie" role="img" aria-label="當月支出分類比例圖" style="background:conic-gradient(' + gradientStops.join(",") + ')"></div>' +
          '<div class="expense-legend" role="list" aria-label="各分類支出金額與百分比">' +
            categories.map(function (category) {
              var percentage = (Math.round(category.percentage * 10) / 10).toFixed(1).replace(/\.0$/, "") + "%";
              return '<div class="expense-legend-row" role="listitem">' +
                '<span class="expense-category"><span class="expense-swatch" aria-hidden="true" style="--slice-color:' + category.color + '"></span><span class="expense-category-name">' + esc(category.name) + '</span></span>' +
                '<span class="expense-amount">' + money(category.amount) + '</span>' +
                '<span class="expense-percent">' + percentage + '</span>' +
              '</div>';
            }).join("") +
          '</div>' +
        '</div>';
    } else {
      $("cats").innerHTML = '<div class="empty-state"><img class="mascot" src="./images/penguin.jpg" alt="" aria-hidden="true"><span>這個月還沒有支出</span></div>';
    }
    renderMonthlyReport(month, rows, income, expenses, balance, categories);

    $("list").innerHTML = rows.length ? rows.map(function (item) {
      return '<li><span class="d">' + esc(item.date.slice(5).replace("-", "/")) + '</span><span class="n">' + esc(item.category) + (item.note ? "<small>" + esc(item.note) + "</small>" : "") + '</span><span class="amt ' + (item.type === "in" ? "in" : "out") + '">' + (item.type === "in" ? "+" : "-") + money(item.amount) + '</span><button class="del" data-id="' + esc(item.id) + '" aria-label="刪除這一筆">×</button></li>';
    }).join("") : '<li class="empty empty-state"><img class="mascot" src="./images/penguin.jpg" alt="" aria-hidden="true"><span>還沒有記錄，從上方新增第一筆吧。</span></li>';
  }

  function showError(element, label, error) {
    var detail = error && error.message ? "（" + error.message + "）" : "";
    element.textContent = label + detail;
  }

  function applySession(session) {
    var nextUser = session && session.user ? session.user : null;
    if (authInitialized && ((!currentUser && !nextUser) || (currentUser && nextUser && currentUser.id === nextUser.id))) {
      return;
    }

    authInitialized = true;
    currentUser = nextUser;
    loadVersion += 1;
    budgetRequestId += 1;
    budgetState = { month: "", status: "idle", amount: null };
    budgetEditing = false;
    budgetMessage = "";
    $("authPanel").hidden = !!currentUser;
    $("appPanel").hidden = !currentUser;
    $("authMsg").textContent = "";
    $("dataMsg").textContent = "";
    $("msg").textContent = "";

    if (!currentUser) {
      items = [];
      $("accountEmail").textContent = "";
      render();
      return;
    }

    $("accountEmail").textContent = currentUser.email || "";
    items = [];
    render();
    loadTransactions(currentUser, loadVersion);
  }

  async function loadTransactions(user, version) {
    $("dataMsg").textContent = "正在載入雲端紀錄…";
    var result;
    try {
      result = await db.from("transactions")
        .select("id, created_at, user_id, type, amount, category, date, note")
        .eq("user_id", user.id)
        .order("date", { ascending: false })
        .order("created_at", { ascending: false });
    } catch (error) {
      if (version === loadVersion && currentUser && currentUser.id === user.id) {
        showError($("dataMsg"), "載入紀錄失敗，請重新整理或稍後再試。", error);
      }
      return;
    }

    if (version !== loadVersion || !currentUser || currentUser.id !== user.id) {
      return;
    }
    if (result.error) {
      showError($("dataMsg"), "載入紀錄失敗，請重新整理或稍後再試。", result.error);
      render();
      return;
    }

    items = (result.data || []).map(function (row) {
      return {
        id: row.id,
        created_at: row.created_at,
        user_id: row.user_id,
        type: row.type,
        amount: Number(row.amount),
        category: row.category,
        date: row.date,
        note: row.note || ""
      };
    });
    $("dataMsg").textContent = "";
    render();
  }

  $("tOut").onclick = function () {
    setType("out");
  };
  $("tIn").onclick = function () {
    setType("in");
  };
  $("loginForm").onsubmit = async function (event) {
    event.preventDefault();
    $("authMsg").textContent = "";
    $("login").disabled = true;
    try {
      var result = await db.auth.signInWithPassword({
        email: $("email").value.trim(),
        password: $("password").value
      });
      if (result.error) {
        showError($("authMsg"), "登入失敗，請確認 Email 與密碼後重試。", result.error);
      } else {
        $("password").value = "";
      }
    } catch (error) {
      showError($("authMsg"), "登入失敗，請檢查網路連線後重試。", error);
    } finally {
      $("login").disabled = false;
    }
  };
  $("logout").onclick = async function () {
    $("logout").disabled = true;
    $("dataMsg").textContent = "";
    try {
      var result = await db.auth.signOut();
      if (result.error) {
        showError($("dataMsg"), "登出失敗，請稍後再試。", result.error);
      }
    } catch (error) {
      showError($("dataMsg"), "登出失敗，請檢查網路連線後重試。", error);
    } finally {
      $("logout").disabled = false;
    }
  };
  $("add").onclick = async function () {
    var amount = parseFloat($("amt").value);
    var date = $("date").value;

    if (!(amount > 0)) {
      $("msg").textContent = "請輸入大於 0 的金額。";
      return;
    }
    if (!date) {
      $("msg").textContent = "請選擇日期。";
      return;
    }

    $("msg").textContent = "";
    if (!currentUser) {
      $("msg").textContent = "登入狀態已失效，請重新登入後再新增。";
      return;
    }

    var userId = currentUser.id;
    $("add").disabled = true;
    var result;
    try {
      result = await db.from("transactions").insert({
        user_id: userId,
        type: type,
        amount: amount,
        category: $("cat").value,
        date: date,
        note: $("note").value.trim()
      }).select("id, created_at, user_id, type, amount, category, date, note").single();
    } catch (error) {
      showError($("msg"), "新增紀錄失敗，請檢查網路連線後重試。", error);
      return;
    } finally {
      $("add").disabled = false;
    }

    if (result.error) {
      showError($("msg"), "新增紀錄失敗，請確認資料後重試。", result.error);
      return;
    }
    if (!currentUser || currentUser.id !== userId) {
      return;
    }

    var row = result.data;
    items.push({
      id: row.id,
      created_at: row.created_at,
      user_id: row.user_id,
      type: row.type,
      amount: Number(row.amount),
      category: row.category,
      date: row.date,
      note: row.note || ""
    });
    $("amt").value = "";
    $("note").value = "";
    $("m").value = date.slice(0, 7);
    render();
    $("amt").focus();
  };
  $("amt").addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
      $("add").click();
    }
  });
  $("list").onclick = async function (event) {
    var button = event.target.closest(".del");
    if (!button) {
      return;
    }
    if (!currentUser) {
      $("dataMsg").textContent = "登入狀態已失效，請重新登入後再刪除。";
      return;
    }
    var id = button.dataset.id;
    var userId = currentUser.id;
    button.disabled = true;
    $("dataMsg").textContent = "";
    var result;
    try {
      result = await db.from("transactions")
        .delete()
        .eq("id", id)
        .eq("user_id", userId)
        .select("id");
    } catch (error) {
      showError($("dataMsg"), "刪除紀錄失敗，請檢查網路連線後重試。", error);
      button.disabled = false;
      return;
    }
    button.disabled = false;
    if (!currentUser || currentUser.id !== userId) {
      return;
    }
    if (result.error) {
      showError($("dataMsg"), "刪除紀錄失敗，請稍後再試。", result.error);
      return;
    }
    if (!result.data || !result.data.length) {
      $("dataMsg").textContent = "刪除失敗：找不到這筆紀錄，或目前帳號沒有刪除權限。";
      return;
    }
    items = items.filter(function (item) {
      return item.id !== id;
    });
    render();
  };
  $("budgetCard").addEventListener("click", function (event) {
    var button = event.target.closest("[data-budget-action]");
    if (!button || budgetBusy) return;
    var action = button.getAttribute("data-budget-action");
    var month = $("m").value;
    if (action === "retry") {
      loadBudget(month);
    } else if (action === "edit" && budgetState.status === "ready") {
      budgetEditing = true;
      budgetMessage = "";
      render();
      $("budgetAmount").focus();
    } else if (action === "cancel") {
      budgetEditing = false;
      budgetMessage = "";
      render();
    } else if (action === "clear") {
      saveBudget(month, 0);
    }
  });
  $("budgetCard").addEventListener("submit", function (event) {
    if (event.target.id !== "budgetForm") return;
    event.preventDefault();
    if (budgetBusy) return;
    var rawValue = $("budgetAmount").value.trim();
    var budget = Number(rawValue);
    if (!rawValue || !Number.isFinite(budget) || budget < 0) {
      $("budgetMessage").textContent = "請輸入有效且不小於 0 的預算金額。";
      return;
    }
    saveBudget($("m").value, budget);
  });
  $("m").onchange = function () {
    budgetRequestId += 1;
    budgetEditing = false;
    budgetMessage = "";
    render();
  };

  $("date").addEventListener("input", updateDateDisplay);
  $("date").addEventListener("change", updateDateDisplay);
  $("date").value = today();
  updateDateDisplay();
  $("m").value = today().slice(0, 7);
  fillCats();
  render();

  if (!window.supabase || !window.supabase.createClient) {
    $("authMsg").textContent = "無法載入 Supabase 用戶端，請確認網路連線後重新整理。";
    $("login").disabled = true;
    return;
  }

  var db = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  db.auth.onAuthStateChange(function (_event, session) {
    window.setTimeout(function () {
      applySession(session);
    }, 0);
  });
  db.auth.getSession().then(function (result) {
    if (result.error) {
      showError($("authMsg"), "無法確認登入狀態，請重新整理頁面。", result.error);
      return;
    }
    applySession(result.data.session);
  }).catch(function (error) {
    showError($("authMsg"), "無法確認登入狀態，請檢查網路連線後重試。", error);
  });

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      var appScope = new URL("./", document.baseURI);
      var workerUrl = new URL("./service-worker.js", document.baseURI);
      navigator.serviceWorker.register(workerUrl.href, { scope: appScope.pathname })
        .catch(function (error) {
          console.error("Service Worker 註冊失敗：", error);
        });
    });
  }
})();

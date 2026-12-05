const MAX_ANALYTICS_TREND_DAYS = 3_660;

export function isValidAnalyticsDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1 || month < 1 || month > 12) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= daysInMonth[month - 1];
}

export function initializeAnalytics({
  getState,
  getToday,
  getAllSubjects,
  getTaskSubject,
  getTaskEventId,
  getTaskStudyRecordOnDate,
  getStudyTaskGroupKey,
  formatDate,
  formatDuration,
  formatCalendarDuration,
  getWeekStart,
  shiftDate,
  escapeHtml,
  calendarArchiveTotal = null,
}) {
  const analyticsDialog = document.createElement("dialog");
  analyticsDialog.className = "modal analytics-dialog";
  analyticsDialog.innerHTML = `
  <div class="modal-heading">
    <h2>学習分析</h2>
    <button class="icon-button" type="button" data-close-dialog aria-label="閉じる">×</button>
  </div>
  <label>累計学習時間・実施量
    <select data-analytics-goal></select>
  </label>
  <div data-analytics-body></div>`;
  document.body.append(analyticsDialog);
  analyticsDialog.addEventListener("click", (event) => {
    if (event.target.closest("[data-close-dialog]") || event.target === analyticsDialog) {
      analyticsDialog.close();
    }
  });

  const analyticsHeading = calendarArchiveTotal
    ?.closest(".calendar-archive-total")?.querySelector("h3");
  if (analyticsHeading) {
    analyticsHeading.classList.add("analytics-heading");
    analyticsHeading.insertAdjacentHTML("beforeend",
      '<button class="button button-secondary button-small" type="button" data-open-analytics>詳細</button>');
  }

  function getAnalyticsRecords(eventId) {
    const state = getState();
    const records = [];
    state.tasks.forEach((task) => {
      if (eventId && getTaskEventId(task) !== eventId) return;
      const subject = getTaskSubject(task) || "科目未設定";
      const add = (date, seconds) => {
        if (isValidAnalyticsDate(date) && Number.isFinite(seconds) && seconds > 0) {
          records.push({ date, subject, seconds });
        }
      };
      const running = state.studyTimer?.taskId === task.id && state.studyTimer.startedAt
        ? Math.max(0, Math.floor((Date.now() - state.studyTimer.startedAt) / 1000))
        : 0;
      add(task.date, (task.studySeconds || 0) + running);
      (task.studyLogs || []).forEach((log) => add(log.date, log.seconds));
    });
    return records;
  }

  function sumSeconds(records) {
    return records.reduce((total, record) => total + record.seconds, 0);
  }

  function groupSeconds(records, key) {
    const result = new Map();
    records.forEach((record) => {
      result.set(record[key], (result.get(record[key]) || 0) + record.seconds);
    });
    return result;
  }

  function renderAnalyticsPie(records) {
    const total = sumSeconds(records);
    const subjects = [...groupSeconds(records, "subject")].sort((a, b) => b[1] - a[1]);
    let position = 0;
    const items = subjects.map(([subject, seconds]) => {
      const color = `hsl(${Math.round((150 + getAllSubjects().indexOf(subject) * 137.5) % 360)} 55% 55%)`;
      const start = position;
      position += (seconds / total) * 100;
      return { subject, seconds, color, slice: `${color} ${start}% ${position}%` };
    });
    let end = 0;
    const pieData = items.map((item) => {
      const percent = (item.seconds / total) * 100;
      end += percent;
      return {
        end,
        label: `${item.subject}：${formatDuration(item.seconds)}（${Math.round(percent)}%）`,
      };
    });
    return `<div class="analytics-pie" style="background:conic-gradient(${items.map((item) => item.slice).join(",")})" data-pie="${escapeHtml(JSON.stringify(pieData))}" aria-hidden="true"></div>
    <p class="analytics-pie-value" aria-live="polite">グラフをタップすると科目を表示します。</p>
    <ul class="analytics-list">${items.map((item) => `<li>
      <span><i style="background:${item.color}"></i>${escapeHtml(item.subject)}</span>
      <span>${Math.round((item.seconds / total) * 100)}%</span>
      <time>${formatDuration(item.seconds)}</time>
    </li>`).join("")}</ul>`;
  }

  function renderAnalyticsComparison(records) {
    const today = getToday();
    const between = (start, end) => sumSeconds(records.filter((r) => r.date >= start && r.date <= end));
    const weekStart = getWeekStart(today);
    const monthStart = `${today.slice(0, 8)}01`;
    const previousMonthEnd = shiftDate(monthStart, -1);
    const previousMonthStart = `${previousMonthEnd.slice(0, 8)}01`;
    const day = Math.min(Number(today.slice(8)), Number(previousMonthEnd.slice(8)));
    const previousMonthTo = `${previousMonthEnd.slice(0, 8)}${String(day).padStart(2, "0")}`;
    const card = (title, current, previous) => {
      const difference = current - previous;
      const sign = difference > 0 ? "＋" : difference < 0 ? "−" : "±";
      return `<div class="analytics-card">
      <strong>${title}</strong>
      <b>${formatCalendarDuration(current)}</b>
      <span>前の期間 ${formatCalendarDuration(previous)}</span>
      <span>差 ${sign}${formatCalendarDuration(Math.abs(difference))}</span>
    </div>`;
    };
    return `<div class="analytics-grid">
    ${card("今週", between(weekStart, today), between(shiftDate(weekStart, -7), shiftDate(today, -7)))}
    ${card("今月", between(monthStart, today), between(previousMonthStart, previousMonthTo))}
  </div>`;
  }

  function renderAnalyticsTrend(records) {
    const today = getToday();
    const daily = groupSeconds(records, "date");
    const dates = [...daily.keys()].sort();
    const lastDate = dates[dates.length - 1] > today ? dates[dates.length - 1] : today;
    const earliestDate = shiftDate(lastDate, 1 - MAX_ANALYTICS_TREND_DAYS);
    const startDate = dates[0] < earliestDate ? earliestDate : dates[0];
    const days = [];
    for (let date = startDate; date <= lastDate; date = shiftDate(date, 1)) {
      days.push({ date, seconds: daily.get(date) || 0 });
    }

    const maxMinutes = Math.max(...days.map((day) => day.seconds)) / 60;
    const step = [5, 10, 15, 30, 60, 120, 180, 240, 360]
      .find((value) => maxMinutes / value <= 5) || Math.ceil(maxMinutes / 300) * 60;
    const topMinutes = Math.max(1, Math.ceil(maxMinutes / step)) * step;

    const spacing = 40;
    const padding = 24;
    const top = 12;
    const bottom = 162;
    const height = 196;
    const width = padding * 2 + (days.length - 1) * spacing;
    const x = (index) => padding + index * spacing;
    const y = (minutes) => bottom - (minutes / topMinutes) * (bottom - top);
    const ticks = Array.from({ length: topMinutes / step + 1 }, (_, index) => index * step);

    const axis = ticks.map((tick) => (
      `<text x="48" y="${y(tick) + 3}" text-anchor="end">${formatCalendarDuration(tick * 60)}</text>`
    )).join("");
    const gridLines = ticks.map((tick) => (
      `<line class="analytics-grid-line" x1="0" x2="${width}" y1="${y(tick)}" y2="${y(tick)}" />`
    )).join("");
    const line = days.map((day, index) => `${x(index)},${y(day.seconds / 60)}`).join(" ");

    const points = days.map((day, index) => {
      const label = `${formatDate(day.date, { year: "numeric", month: "numeric", day: "numeric" })}：${formatDuration(day.seconds)}`;
      const showYear = index === 0 || day.date.endsWith("-01-01");
      return `<text x="${x(index)}" y="178" text-anchor="middle">${escapeHtml(formatDate(day.date))}</text>
      ${showYear ? `<text x="${x(index)}" y="191" text-anchor="middle">${day.date.slice(0, 4)}</text>` : ""}
      <circle class="analytics-dot" cx="${x(index)}" cy="${y(day.seconds / 60)}" r="3.5" />
      <rect class="analytics-date-hit" x="${x(index) - spacing / 2}" y="0" width="${spacing}" height="${height}" data-chart-date="${escapeHtml(day.date)}"><title>${escapeHtml(label)}</title></rect>`;
    }).join("");

    return `<div class="analytics-chart">
      <svg class="analytics-axis" width="52" height="${height}" aria-hidden="true">${axis}</svg>
      <div class="analytics-chart-scroll" tabindex="0">
        <svg width="${width}" height="${height}" role="img" aria-label="日別の学習時間の折れ線グラフ">
          ${gridLines}
          <polyline class="analytics-line" points="${line}" />
          ${points}
        </svg>
      </div>
    </div>
    <p class="form-hint">グラフか日付をタップすると、その日の詳細を表示します。</p>
    <div class="analytics-day-detail" aria-live="polite"></div>`;
  }

  function getAnalyticsAmountRecords(eventId) {
    const state = getState();
    const records = [];
    state.tasks.forEach((task) => {
      if (eventId && getTaskEventId(task) !== eventId) return;
      (task.studyLogs || []).forEach((log) => {
        if (isValidAnalyticsDate(log.date) && Number.isFinite(log.amount) && log.amount > 0) {
          records.push({ date: log.date, amount: log.amount });
        }
      });
      if (!task.dailyTodo && Number.isFinite(task.actual) && task.actual > 0
        && isValidAnalyticsDate(task.date)) {
        const logged = (task.studyLogs || []).reduce((total, log) => total + (log.amount || 0), 0);
        const legacyAmount = Math.max(0, task.actual - logged);
        if (legacyAmount > 0) records.push({ date: task.date, amount: legacyAmount });
      }
    });
    return records;
  }

  function renderAnalyticsAmountTrend(records, eventId) {
    const today = getToday();
    const daily = new Map();
    records.forEach((record) => {
      daily.set(record.date, (daily.get(record.date) || 0) + record.amount);
    });
    if (!daily.size) return '<p class="muted-empty">実施量の記録はまだありません。</p>';

    const dates = [...daily.keys()].sort();
    const lastDate = dates[dates.length - 1] > today ? dates[dates.length - 1] : today;
    const earliestDate = shiftDate(lastDate, 1 - MAX_ANALYTICS_TREND_DAYS);
    const start = dates[0] < earliestDate ? earliestDate : dates[0];
    const days = [];
    let cumulative = [...daily]
      .filter(([date]) => date < start)
      .reduce((total, [, amount]) => total + amount, 0);
    for (let date = start; date <= lastDate; date = shiftDate(date, 1)) {
      cumulative += daily.get(date) || 0;
      days.push({ date, amount: cumulative });
    }

    const state = getState();
    const target = state.goals
      .filter((goal) => !eventId || goal.eventId === eventId)
      .reduce((total, goal) => total + (goal.total || 0) * (goal.laps || 0), 0);
    const maxAmount = Math.max(target, ...days.map((day) => day.amount), 1);
    const stepAmount = Math.max(1, Math.ceil(maxAmount / 5));
    const topAmount = Math.ceil(maxAmount / stepAmount) * stepAmount;
    const spacing = 40;
    const padding = 24;
    const top = 12;
    const bottom = 162;
    const height = 196;
    const width = padding * 2 + (days.length - 1) * spacing;
    const x = (index) => padding + index * spacing;
    const y = (amount) => bottom - (amount / topAmount) * (bottom - top);
    const line = days.map((day, index) => `${x(index)},${y(day.amount)}`).join(" ");
    const gridLines = Array.from({ length: 6 }, (_, index) => {
      const amount = topAmount * index / 5;
      return `<line class="analytics-grid-line" x1="0" x2="${width}" y1="${y(amount)}" y2="${y(amount)}" />`;
    }).join("");
    const points = days.map((day, index) => {
      const showYear = index === 0 || day.date.endsWith("-01-01");
      return `<text x="${x(index)}" y="178" text-anchor="middle">${formatDate(day.date)}</text>
      ${showYear ? `<text x="${x(index)}" y="191" text-anchor="middle">${day.date.slice(0, 4)}</text>` : ""}
      <circle class="analytics-dot" cx="${x(index)}" cy="${y(day.amount)}" r="3.5"><title>${formatDate(day.date)}：累計 ${day.amount}</title></circle>`;
    }).join("");

    return `<div class="analytics-chart">
      <svg class="analytics-axis" width="52" height="${height}" aria-hidden="true"></svg>
      <div class="analytics-chart-scroll" tabindex="0">
        <svg width="${width}" height="${height}" role="img" aria-label="実施量の累計折れ線グラフ">
          ${gridLines}
          <line class="analytics-line" x1="0" x2="${width}" y1="${y(target)}" y2="${y(target)}" />
          <polyline class="analytics-line" points="${line}" />
          ${points}
        </svg>
      </div>
    </div>
    <p class="form-hint">折れ線は累計実施量、横線は全周回を含む目標量 ${target} です。</p>`;
  }

  function renderAnalyticsHabits(records) {
    const today = getToday();
    const pastRecords = records.filter((record) => record.date <= today);
    const daily = groupSeconds(pastRecords, "date");
    const dates = [...daily.keys()].sort();
    let longest = 0;
    let run = 0;
    dates.forEach((date, index) => {
      run = index > 0 && shiftDate(dates[index - 1], 1) === date ? run + 1 : 1;
      longest = Math.max(longest, run);
    });
    let cursor = daily.has(today) ? today : shiftDate(today, -1);
    let current = 0;
    while (daily.has(cursor)) {
      current += 1;
      cursor = shiftDate(cursor, -1);
    }
    const average = dates.length ? sumSeconds(pastRecords) / dates.length : 0;
    const card = (title, value) => `<div class="analytics-card"><strong>${title}</strong><b>${value}</b></div>`;
    return `<div class="analytics-grid">
    ${card("勉強した日数", `${dates.length}日`)}
    ${card("勉強した日の平均", formatCalendarDuration(average))}
    ${card("現在の連続日数", `${current}日`)}
    ${card("最長の連続日数", `${longest}日`)}
  </div>`;
  }

  function renderAnalytics() {
    const eventId = analyticsDialog.querySelector("[data-analytics-goal]").value;
    const records = getAnalyticsRecords(eventId);
    const amountRecords = getAnalyticsAmountRecords(eventId);
    const body = analyticsDialog.querySelector("[data-analytics-body]");
    const total = `<p class="analytics-total">${formatDuration(sumSeconds(records))}</p>`;
    body.innerHTML = (records.length || amountRecords.length)
      ? `${total}
      ${records.length ? `<h3>科目別学習時間</h3>${renderAnalyticsPie(records)}
      <h3>期間比較</h3>${renderAnalyticsComparison(records)}
      <h3>日別の学習時間の推移</h3>${renderAnalyticsTrend(records)}
      <h3>学習習慣</h3>${renderAnalyticsHabits(records)}` : ""}
      <h3>実施量の累計（全周回込み）</h3>${renderAnalyticsAmountTrend(amountRecords, eventId)}`
      : `${total}<p class="muted-empty">学習時間と実施量の記録はまだありません。</p>`;
    requestAnimationFrame(() => {
      const scroll = body.querySelector(".analytics-chart-scroll");
      if (scroll) scroll.scrollLeft = scroll.scrollWidth;
    });
  }

  function renderAnalyticsDayDetail(date, eventId) {
    const state = getState();
    const groups = new Map();
    state.tasks.forEach((task) => {
      if (eventId && getTaskEventId(task) !== eventId) return;
      const { seconds, amount } = getTaskStudyRecordOnDate(task, date);
      if (!seconds && !amount) return;
      const key = getStudyTaskGroupKey(task);
      const group = groups.get(key) || { task, seconds: 0, amount: 0 };
      group.seconds += seconds;
      group.amount += amount;
      groups.set(key, group);
    });
    const items = [...groups.values()].sort((a, b) => b.seconds - a.seconds);
    const total = items.reduce((sum, item) => sum + item.seconds, 0);
    const rows = items.map(({ task, seconds, amount }) => {
      const pool = state.pools.find((item) => item.id === task.poolId);
      const amountText = amount ? ` ・ 実績 ${amount} ${pool?.unit || task.unit || ""}` : "";
      return `<div class="analytics-card">
      <strong>${escapeHtml(pool?.title || task.title)}</strong>
      <span>${escapeHtml(getTaskSubject(task) || "科目未設定")} ・ ${formatDuration(seconds)}${escapeHtml(amountText)}</span>
    </div>`;
    }).join("");
    return `<h4>${formatDate(date, { year: "numeric", month: "long", day: "numeric", weekday: "short" })}</h4>
    <p>合計 ${formatDuration(total)}</p>
    ${rows || '<p class="muted-empty">この日の記録はありません。</p>'}`;
  }

  function openAnalytics() {
    const select = analyticsDialog.querySelector("[data-analytics-goal]");
    select.innerHTML = `<option value="">すべて</option>${getState().events
      .map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.title)}</option>`)
      .join("")}`;
    renderAnalytics();
    analyticsDialog.showModal();
    analyticsDialog.scrollTop = 0;
  }

  document.addEventListener("click", (event) => {
    if (!event.target.closest("[data-open-analytics]")) return;
    openAnalytics();
  });

  analyticsDialog.querySelector("[data-analytics-goal]")
    .addEventListener("change", renderAnalytics);

  analyticsDialog.addEventListener("click", (event) => {
    const pie = event.target.closest("[data-pie]");
    if (!pie) return;
    const rect = pie.getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    if (Math.hypot(dx, dy) > rect.width / 2) return;
    const position = ((Math.atan2(dx, -dy) / (2 * Math.PI)) * 100 + 100) % 100;
    const slices = JSON.parse(pie.dataset.pie);
    const slice = slices.find((item) => position < item.end) || slices[slices.length - 1];
    analyticsDialog.querySelector(".analytics-pie-value").textContent = slice.label;
  });

  analyticsDialog.addEventListener("click", (event) => {
    const dateButton = event.target.closest("[data-chart-date]");
    if (!dateButton) return;
    const eventId = analyticsDialog.querySelector("[data-analytics-goal]").value;
    const detail = analyticsDialog.querySelector(".analytics-day-detail");
    detail.innerHTML = renderAnalyticsDayDetail(dateButton.dataset.chartDate, eventId);
    detail.scrollIntoView({ block: "nearest", behavior: "smooth" });
  });

  return openAnalytics;
}

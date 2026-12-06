import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  isOverdueUnsubmittedSubmission,
  isTaskCompletedOnDate,
  isTaskMinimumAchieved,
  mergeGuestState,
  normalizeState,
  restoreBackup,
  getLapProgress,
  shouldShowTaskInPast,
  shouldShowTaskInToday,
} from "../modules/state-model.js";

test("merges guest planner data into an account without replacing unrelated cloud items", () => {
  const accountState = {
    events: [{ id: "cloud-event", title: "クラウドのイベント" }],
    goals: [],
    quizzes: [],
    pools: [],
    tasks: [{ id: "shared-task", title: "クラウドのタスク" }],
    studyTimer: null,
    settings: { subjects: ["クラウド科目"], periodCount: 6 },
  };
  const guestState = {
    events: [{ id: "guest-event", title: "ゲストのイベント" }],
    goals: [],
    quizzes: [],
    pools: [],
    tasks: [
      { id: "guest-task", title: "ゲストのタスク" },
      { id: "shared-task", title: "連携側の同一ID" },
    ],
    studyTimer: null,
    settings: { subjects: ["ゲスト科目"], periodCount: 4 },
  };

  const merged = mergeGuestState(accountState, guestState, () => "generated-event");

  assert.deepEqual(merged.events.map((event) => event.id), ["cloud-event", "guest-event"]);
  assert.deepEqual(merged.tasks.map((task) => task.id), ["shared-task", "guest-task"]);
  assert.equal(merged.tasks[0].title, "連携側の同一ID");
  assert.deepEqual(merged.settings, { subjects: ["ゲスト科目"], periodCount: 4 });
});

test("restores supported backup files and rejects malformed or unsupported backups", () => {
  const backup = {
    format: "study-planner-backup",
    version: 1,
    exportedAt: "2026-12-05T07:27:04.875Z",
    state: {
      events: [],
      goals: [],
      quizzes: [],
      pools: [],
      tasks: [{ id: "task-1", title: "保存済みタスク", studyLogs: [{ date: "2026-12-01", seconds: 60, amount: 0 }] }],
      studyTimer: null,
      settings: { subjects: ["英語"], periodCount: 6 },
    },
  };

  const restored = restoreBackup(backup, () => "generated-id");
  assert.equal(restored.tasks[0].studyLogs[0].seconds, 60);
  assert.deepEqual(restored.settings, { subjects: ["英語"], periodCount: 6 });
  assert.throws(() => restoreBackup({ ...backup, version: 2 }, () => "generated-id"), /対応していない形式/);
  assert.throws(
    () => restoreBackup({ ...backup, state: { ...backup.state, tasks: [null] } }, () => "generated-id"),
    /対応していない形式/,
  );
  assert.throws(
    () => restoreBackup({
      ...backup,
      state: { ...backup.state, tasks: [{ id: "task-1" }] },
    }, () => "generated-id"),
    /対応していない形式/,
  );
  assert.throws(
    () => restoreBackup({
      ...backup,
      state: { ...backup.state, settings: { ...backup.state.settings, subjects: [] } },
    }, () => "generated-id"),
    /対応していない形式/,
  );
});

test("calculates unlimited lap progress from cumulative task records", () => {
  assert.deepEqual(
    getLapProgress(11, 10),
    { lap: 2, lapCompleted: 1, lapSize: 10, percent: 10, completed: 11 },
  );
  assert.equal(getLapProgress(10, 10).lap, 1);
  assert.equal(getLapProgress(10, 10).lapCompleted, 10);
  assert.equal(getLapProgress(31, 10).lap, 4);
  assert.equal(getLapProgress(31, 10).lapCompleted, 1);
  assert.equal(getLapProgress(30, 10).lap, 3);
  assert.equal(getLapProgress(30, 10).lapCompleted, 10);
  assert.ok(getLapProgress(0, 10));
});

test("task cards contain lap progress bar and always-available completion control", () => {
  const appSource = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(appSource, /task-lap-progress/);
  assert.match(appSource, /class="progress-track"/);
  assert.match(appSource, /aria-valuenow="\$\{lapProgress\.percent\}"/);
  assert.match(appSource, /data-mark-task-complete/);
  assert.match(appSource, /data-past-group="daily-todos"/);
  const htmlSource = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(htmlSource, /past-expand-hint[^>]*>タップすると展開します<\/p>/);
  assert.match(appSource, /data-past-group="schedules"/);
  assert.match(appSource, /past-events-container/);
  assert.match(appSource, /past-daily-todos/);
  assert.match(appSource, /past-schedules/);
  assert.match(appSource, /dataset\.pastGroup = "past-events"/);
  assert.match(appSource, /const achieved = task\.dailyTodo/);
  assert.match(appSource, /recorded >= Number\(task\.minimum \|\| 0\)/);
  assert.match(appSource, /recordedToday < Number\(task\.minimum \|\| 0\)/);
  assert.match(appSource, /task\.dailyTodo\s*\n?\s*\? true/);
  const cssSource = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(cssSource, /\.past-events-container, \.past-daily-todos, \.past-schedules \{[^}]*margin: 12px 0 0;/);
  assert.match(cssSource, /\.past-schedule-summary \{[^}]*min-height: 44px;/);
  assert.match(cssSource, /\.task-main \{[^}]*flex: 1 1 auto;/);
  assert.match(cssSource, /\.task-lap-progress \{[^}]*width: 100%;[^}]*max-width: none;/);
  assert.match(cssSource, /\.task-lap-meta strong \{[^}]*margin-left: auto;[^}]*text-align: right;/);
  assert.match(appSource, /計画の登録から始めましょう/);
  assert.match(appSource, /長期計画を登録しましょう/);
  assert.match(appSource, /週間プールを作成しましょう/);
  assert.match(appSource, /表示中の科目の週間プールはありません/);
});

test("marks expired weekly pools with remaining work", () => {
  const appSource = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const cssSource = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

  assert.match(appSource, /const overdueUncompleted = expired && remaining > 0;/);
  assert.match(appSource, /pool-card\$\{overdueUncompleted \? " expired-uncompleted" : ""\}/);
  assert.match(appSource, /const currentPools = state\.pools\.filter\(\(pool\) => pool\.status !== "closed" &&/);
  assert.match(appSource, /const pastPools = state\.pools\.filter\(\(pool\) => pool\.status !== "closed" &&/);
  assert.match(cssSource, /\.pool-card\.expired-uncompleted \{[^}]*background: #fff3f1;/);
});

test("auto-adds submissions to weekly pools and keeps quizzes as daily todo actions", () => {
  const appSource = readFileSync(new URL("../app.js", import.meta.url), "utf8");

  assert.match(appSource, /schedule\.kind !== "submission" \|\| today < getSchedulePoolStart/);
  assert.match(appSource, /const poolButton = quiz\.kind !== "submission"/);
  assert.match(appSource, /: matchingPool\s*\? ""\s*:/);
  assert.match(appSource, /quiz\.kind === "submission" \|\| completedTask \|\| hasTodayTask \? "" : `<button class="text-button" type="button" data-add-quiz-task=/);
});

test("submission quantity and progress are limited to submissions", () => {
  const appSource = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const htmlSource = readFileSync(new URL("../index.html", import.meta.url), "utf8");

  assert.match(htmlSource, /id="submission-amount-field" hidden>提出量<input name="amount" type="number" min="1" step="1" value="1" \/>/);
  assert.match(appSource, /form\.elements\.amount\.required = !isQuiz;/);
  assert.match(appSource, /schedule\.kind === "submission" \? Math\.max\(1, Number\(schedule\.amount\) \|\| 1\) : 1/);
  assert.match(appSource, /function renderSubmissionProgress\(quiz, pool\) \{\s*if \(quiz\.kind !== "submission"\) return "";/);
});

test("keeps a completed submission in today's tasks until submitted", () => {
  const task = {
    id: "task-1",
    quizId: "submission-1",
    date: "2026-11-30",
    completed: true,
  };
  const state = {
    pools: [],
    goals: [],
    quizzes: [{ id: "submission-1", kind: "submission", date: "2026-11-29" }],
  };

  assert.equal(shouldShowTaskInToday(task, state, "2026-12-02"), true);
  assert.equal(shouldShowTaskInPast(task, state, "2026-12-02"), false);
  assert.equal(isOverdueUnsubmittedSubmission(task, state, "2026-12-02"), true);

  task.submitted = true;
  assert.equal(shouldShowTaskInToday(task, state, "2026-12-02"), false);
  assert.equal(shouldShowTaskInPast(task, state, "2026-12-02"), true);
  assert.equal(isOverdueUnsubmittedSubmission(task, state, "2026-12-02"), false);
});

test("preserves the independent daily todo marker when normalizing tasks", () => {
  const normalized = normalizeState({
    tasks: [
      {
        id: "daily-1",
        dailyTodo: true,
        dailyTodoCompletedDates: ["2026-12-01", "invalid"],
        total: 10,
      },
      { id: "pool-1", dailyTodo: "true" },
    ],
  }, () => "legacy-event");

  assert.equal(normalized.tasks[0].dailyTodo, true);
  assert.deepEqual(normalized.tasks[0].dailyTodoCompletedDates, ["2026-12-01"]);
  assert.equal(normalized.tasks[0].total, 10);
  assert.equal(normalized.tasks[1].dailyTodo, false);
});

test("completed daily todos leave today and enter the past on the next day", () => {
  const task = {
    id: "daily-1",
    dailyTodo: true,
    dailyTodoCompletedDates: ["2026-12-02"],
  };
  const state = { pools: [], goals: [], quizzes: [] };

  assert.equal(shouldShowTaskInToday(task, state, "2026-12-02"), true);
  assert.equal(shouldShowTaskInPast(task, state, "2026-12-02"), false);
  assert.equal(shouldShowTaskInToday(task, state, "2026-12-03"), false);
  assert.equal(shouldShowTaskInPast(task, state, "2026-12-03"), true);
});

test("keeps uncompleted daily todos visible every day and out of the past section", () => {
  const task = {
    id: "daily-1",
    dailyTodo: true,
    date: "2026-12-01",
    completed: true,
  };
  const state = { pools: [], goals: [], quizzes: [] };

  assert.equal(shouldShowTaskInToday(task, state, "2026-12-02"), true);
  assert.equal(shouldShowTaskInToday(task, state, "2026-12-03"), true);
  assert.equal(shouldShowTaskInPast(task, state, "2026-12-03"), false);
});

test("daily todo completion choice is only triggered by the card completion button", () => {
  const appSource = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const htmlSource = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const recordSubmit = appSource.match(/document\.querySelector\("#complete-form"\)\.addEventListener\("submit", \(event\) => \{[\s\S]*?\n\}\);/)?.[0];

  assert.match(htmlSource, /id="daily-complete-dialog"/);
  assert.match(htmlSource, /明日からはこのToDoは「今日」に表示されません/);
  assert.match(htmlSource, /data-daily-complete-choice="keep">残す/);
  assert.match(htmlSource, /data-daily-complete-choice="complete">完了/);
  assert.match(appSource, /dailyTodoCompletedDates\.includes\(today\)/);
  assert.ok(recordSubmit);
  assert.match(recordSubmit, /commitTaskRecord\(task\.id, actual, false\)/);
  assert.doesNotMatch(recordSubmit, /dailyCompleteDialog|task-outcome|pendingTaskRecord/);
  assert.doesNotMatch(htmlSource, /data-task-outcome/);
  assert.match(appSource, /if \(task\.dailyTodo\) \{\s*openDialog\(elements\.dailyCompleteDialog\)/);
});

test("keeps completed event tasks out of the past until the event period ends", () => {
  const state = {
    events: [{ id: "event-1", title: "夏期講習", start: "2026-12-01", end: "2026-12-10" }],
    goals: [{ id: "goal-1", eventId: "event-1", submissionDate: "" }],
    pools: [{ id: "pool-1", sourceGoalId: "goal-1" }],
    quizzes: [],
  };
  const task = {
    id: "task-1",
    poolId: "pool-1",
    sourceGoalId: "goal-1",
    date: "2026-12-02",
    completed: true,
  };

  assert.equal(shouldShowTaskInPast(task, state, "2026-12-02"), false);
  assert.equal(shouldShowTaskInPast(task, state, "2026-12-10"), false);
  assert.equal(shouldShowTaskInPast(task, state, "2026-12-11"), true);
});

test("tracks a daily todo's completion separately for each date", () => {
  const task = {
    dailyTodo: true,
    date: "2026-12-01",
    completed: true,
    dailyTodoCompletedDates: ["2026-12-02"],
  };

  assert.equal(isTaskCompletedOnDate(task, "2026-12-01"), true);
  assert.equal(isTaskCompletedOnDate(task, "2026-12-02"), true);
  assert.equal(isTaskCompletedOnDate(task, "2026-12-03"), false);
});

test("calendar amount markers require a non-daily task to meet its minimum", () => {
  assert.equal(isTaskMinimumAchieved({ minimum: 5 }, 4), false);
  assert.equal(isTaskMinimumAchieved({ minimum: 5 }, 5), true);
  assert.equal(isTaskMinimumAchieved({ minimum: 5 }, 0), false);
  assert.equal(isTaskMinimumAchieved({ dailyTodo: true, minimum: 0 }, 5), false);
});

test("recording a daily todo does not update its completion dates", () => {
  const appSource = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const recordCommit = appSource.match(/function commitTaskRecord\(taskId, amount, complete\) \{[\s\S]*?\n\}/)?.[0];

  assert.ok(recordCommit);
  assert.doesNotMatch(recordCommit, /dailyTodoCompletedDates/);
});

test("recognizes submission tasks created from either a linked pool or a long-term goal", () => {
  const state = {
    quizzes: [],
    goals: [{ id: "goal-1", submissionDate: "2026-12-01" }],
    pools: [
      { id: "pool-1", sourceGoalId: "goal-1", deadline: "2026-12-01" },
    ],
    tasks: [
      { id: "pool-task", poolId: "pool-1", date: "2026-12-02", completed: true },
      { id: "goal-task", sourceGoalId: "goal-1", date: "2026-12-02", completed: true },
    ],
  };
  const normalized = normalizeState(state, () => "legacy-event");

  normalized.tasks.forEach((task) => {
    assert.equal(task.kind, "submission");
    assert.equal(task.submitted, false);
    assert.equal(shouldShowTaskInPast(task, normalized, "2026-12-03"), false);
    assert.equal(isOverdueUnsubmittedSubmission(task, normalized, "2026-12-03"), true);
  });
});

test("does not mark a submission overdue until the day after its deadline", () => {
  const task = { id: "task-1", kind: "submission", date: "2026-12-01" };
  const state = { pools: [], goals: [], quizzes: [] };

  assert.equal(isOverdueUnsubmittedSubmission(task, state, "2026-12-01"), false);
});

test("moves a quiz to the past after its date even when it is still incomplete", () => {
  const task = {
    id: "task-1",
    quizId: "quiz-1",
    date: "2026-11-30",
    completed: false,
    status: "active",
  };
  const state = {
    pools: [],
    goals: [],
    quizzes: [{ id: "quiz-1", kind: "quiz", date: "2026-12-03" }],
  };

  assert.equal(shouldShowTaskInToday(task, state, "2026-12-02"), true);
  assert.equal(shouldShowTaskInPast(task, state, "2026-12-02"), false);
  assert.equal(shouldShowTaskInToday(task, state, "2026-12-04"), false);
  assert.equal(shouldShowTaskInPast(task, state, "2026-12-04"), true);
});

test("moves quizzes past their date regardless of status or event end", () => {
  const state = {
    pools: [],
    goals: [],
    events: [{ id: "event-1", end: "2026-12-10" }],
    quizzes: [{ id: "quiz-1", kind: "quiz", date: "2026-12-01", eventId: "event-1" }],
  };

  [
    { status: "active", completed: false },
    { status: "closed", completed: false },
    { status: "active", completed: true },
  ].forEach((status) => {
    const task = { id: "task-1", quizId: "quiz-1", date: "2026-12-01", ...status };
    assert.equal(shouldShowTaskInToday(task, state, "2026-12-02"), false);
    assert.equal(shouldShowTaskInPast(task, state, "2026-12-02"), true);
  });
});

test("hides carried pool tasks and moves declined expired pool tasks to the past", () => {
  const state = {
    pools: [{ id: "pool-1", end: "2026-11-30", eventId: "event-1" }],
    goals: [],
    quizzes: [],
    events: [{ id: "event-1", end: "2026-12-10" }],
  };
  const declinedTask = {
    id: "task-1",
    poolId: "pool-1",
    date: "2026-11-30",
    status: "closed",
  };
  const carriedTask = { ...declinedTask, carriedToDate: "2026-12-06" };

  assert.equal(shouldShowTaskInToday(declinedTask, state, "2026-12-06"), false);
  assert.equal(shouldShowTaskInPast(declinedTask, state, "2026-12-06"), true);
  assert.equal(shouldShowTaskInToday(carriedTask, state, "2026-12-06"), false);
  assert.equal(shouldShowTaskInPast(carriedTask, state, "2026-12-06"), false);
});

test("keeps a submitted assignment in today's section until its deadline passes", () => {
  const task = {
    id: "task-1",
    kind: "submission",
    date: "2026-12-01",
    completed: true,
    submitted: true,
  };
  const state = {
    pools: [],
    goals: [],
    quizzes: [{ id: "submission-1", kind: "submission", date: "2026-12-03" }],
  };
  task.quizId = "submission-1";

  assert.equal(shouldShowTaskInToday(task, state, "2026-12-02"), true);
  assert.equal(shouldShowTaskInPast(task, state, "2026-12-02"), false);
  assert.equal(shouldShowTaskInToday(task, state, "2026-12-04"), false);
  assert.equal(shouldShowTaskInPast(task, state, "2026-12-04"), true);
});

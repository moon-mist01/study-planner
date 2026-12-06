import { formatSubmissionDate } from "./date-utils.js";

export const MAX_SUBJECTS = 30;
export const MAX_SUBJECT_LENGTH = 40;
export const MAX_PERIOD_COUNT = 20;

export function getLapProgress(completed, lapSize) {
  const cumulative = Number.isFinite(Number(completed)) ? Math.max(0, Number(completed)) : 0;
  const size = Number.isSafeInteger(Number(lapSize)) && Number(lapSize) > 0 ? Number(lapSize) : 0;
  if (!size) return null;

  if (cumulative === 0) {
    return { lap: 1, lapCompleted: 0, lapSize: size, percent: 0, completed: 0 };
  }
  if (cumulative % size === 0) {
    const lap = cumulative / size;
    return { lap, lapCompleted: size, lapSize: size, percent: 100, completed: cumulative };
  }

  const lap = Math.floor(cumulative / size) + 1;
  const lapCompleted = cumulative % size;
  return {
    lap,
    lapCompleted,
    lapSize: size,
    percent: Math.round((lapCompleted / size) * 100),
    completed: cumulative,
  };
}

const DEFAULT_SUBJECTS = ["古漢", "現代文", "数学", "英語", "物理", "化学", "歴史", "地理", "公共"];
const DEFAULT_PERIOD_COUNT = 5;

export function emptyState() {
  return {
    events: [],
    goals: [],
    quizzes: [],
    pools: [],
    tasks: [],
    studyTimer: null,
    settings: { subjects: [...DEFAULT_SUBJECTS], periodCount: DEFAULT_PERIOD_COUNT },
  };
}

export function isSubmissionTask(task, { pools = [], quizzes = [], goals = [] }) {
  if (task.kind === "submission") return true;
  const pool = getLinkedTaskPool(task, pools);
  if (pool?.kind === "submission") return true;
  const quizId = task.quizId || pool?.sourceQuizId;
  if (quizzes.some((quiz) => quiz.id === quizId && quiz.kind === "submission")) return true;
  const goalId = task.sourceGoalId || pool?.sourceGoalId || pool?.goalId;
  return goals.some((goal) => goal.id === goalId && Boolean(goal.submissionDate));
}

export function isQuizTask(task, { pools = [], quizzes = [] }) {
  if (task.kind === "quiz") return true;
  const pool = getLinkedTaskPool(task, pools);
  if (pool?.kind === "quiz") return true;
  const quizId = task.quizId || pool?.sourceQuizId;
  return quizzes.some((quiz) => quiz.id === quizId && quiz.kind !== "submission");
}

function getLinkedTaskPool(task, pools) {
  return pools.find((item) => item.id === task.poolId)
    || pools.find((item) => (task.quizId && item.sourceQuizId === task.quizId)
      || (task.sourceGoalId && item.sourceGoalId === task.sourceGoalId));
}

export function getTaskScheduleDeadline(task, state) {
  const pool = getLinkedTaskPool(task, state.pools);
  const goal = state.goals.find((item) => item.id === (task.sourceGoalId || pool?.sourceGoalId || pool?.goalId));
  const quiz = state.quizzes.find((item) => item.id === (task.quizId || pool?.sourceQuizId));
  return pool?.deadline || goal?.submissionDate || quiz?.date || "";
}

export function shouldShowTaskInToday(task, state, today) {
  if (task.dailyTodo) {
    return !(task.dailyTodoCompletedDates || []).some((date) => date < today);
  }
  if (task.carriedToDate || task.status === "closed") return false;
  const deadline = getTaskScheduleDeadline(task, state);
  if (isSubmissionTask(task, state)) {
    return task.date <= today && !(task.submitted && deadline && deadline < today);
  }
  if (isQuizTask(task, state)) {
    if (deadline) return task.date <= today && deadline >= today;
    return task.date === today;
  }
  return task.date === today || (task.date < today && (
    !task.completed && task.status !== "closed"
  ));
}

export function isTaskCompletedOnDate(task, date) {
  if (!task.dailyTodo) return Boolean(task.completed);
  return (task.dailyTodoCompletedDates || []).includes(date)
    || (task.date === date && Boolean(task.completed));
}

function getLinkedTaskEvent(task, state) {
  const pool = getLinkedTaskPool(task, state.pools || []);
  const goalId = task.sourceGoalId || pool?.sourceGoalId || pool?.goalId;
  const goal = (state.goals || []).find((item) => item.id === goalId);
  const quizId = task.quizId || pool?.sourceQuizId;
  const quiz = (state.quizzes || []).find((item) => item.id === quizId);
  const eventId = goal?.eventId || quiz?.eventId || pool?.eventId || "";
  return (state.events || []).find((item) => item.id === eventId);
}

export function isTaskMinimumAchieved(task, amount) {
  const recorded = Number(amount);
  const minimum = Number(task.minimum || 0);
  return !task.dailyTodo
    && Number.isFinite(recorded)
    && Number.isFinite(minimum)
    && recorded > 0
    && recorded >= minimum;
}

export function shouldShowTaskInPast(task, state, today) {
  if (task.dailyTodo) {
    return (task.dailyTodoCompletedDates || []).some((date) => date < today);
  }
  if (task.carriedToDate) return false;
  const pool = getLinkedTaskPool(task, state.pools || []);
  if (task.status === "closed" && pool?.end && pool.end < today) return true;
  const deadline = getTaskScheduleDeadline(task, state);
  if (isQuizTask(task, state)) {
    const quizDate = deadline || task.date;
    return Boolean(quizDate && quizDate < today);
  }
  const event = getLinkedTaskEvent(task, state);
  if (event?.end && event.end >= today) return false;
  if (isSubmissionTask(task, state)) {
    return Boolean(task.submitted && deadline && deadline < today);
  }
  return (task.completed || task.status === "closed")
    && task.date !== today
    && (!isSubmissionTask(task, state) || Boolean(task.submitted));
}

export function isOverdueUnsubmittedSubmission(task, state, today) {
  if (!isSubmissionTask(task, state) || task.submitted) return false;
  const deadline = getTaskScheduleDeadline(task, state);
  return Boolean(deadline && deadline < today);
}

export function reconcileInPeriodStatuses(pools, tasks, today) {
  let changed = false;

  pools.forEach((pool) => {
    if (!pool.start || !pool.end || today < pool.start || today > pool.end) return;
    if (pool.status !== "active") {
      pool.status = "active";
      changed = true;
    }
  });

  tasks.forEach((task) => {
    if (task.carriedToDate) return;
    const pool = task.poolId
      ? pools.find((item) => item.id === task.poolId)
      : pools.find((item) => (task.quizId && item.sourceQuizId === task.quizId)
        || (task.sourceGoalId && item.sourceGoalId === task.sourceGoalId));
    if (!pool?.start || !pool.end || today < pool.start || today > pool.end) return;
    if (task.completed) {
      if (task.status === "closed") {
        task.status = "active";
        changed = true;
      }
    } else if (task.status === "closed") {
      task.status = "active";
      changed = true;
    }
  });

  return changed;
}

export function normalizeState(stored, createId) {
  stored = stored && typeof stored === "object" ? stored : {};
  const events = Array.isArray(stored.events) ? stored.events : [];
  const goals = Array.isArray(stored.goals) ? stored.goals : [];
  events.forEach((event) => {
    event.memo = typeof event.memo === "string" ? event.memo.slice(0, 2000) : "";
    event.alwaysShow = Boolean(event.alwaysShow);
    const pinnedAt = Number(event.pinnedAt);
    event.pinnedAt = Number.isSafeInteger(pinnedAt) && pinnedAt > 0 ? pinnedAt : 0;
  });
  goals.forEach((goal) => {
    goal.memo = typeof goal.memo === "string" ? goal.memo.slice(0, 2000) : "";
  });
  const ungroupedGoals = goals.filter((goal) => !events.some((event) => event.id === goal.eventId));
  if (ungroupedGoals.length) {
    const legacyEvent = {
      id: createId(),
      title: "イベント未設定の長期計画",
      type: "other",
      start: "",
      end: "",
      memo: "",
    };
    events.push(legacyEvent);
    ungroupedGoals.forEach((goal) => { goal.eventId = legacyEvent.id; });
  }
  const storedSubjects = Array.isArray(stored.settings?.subjects)
    ? stored.settings.subjects
      .filter((subject) => typeof subject === "string")
      .map((subject) => subject.trim().slice(0, MAX_SUBJECT_LENGTH))
      .filter((subject, index, subjects) => subject && subjects.indexOf(subject) === index)
      .slice(0, MAX_SUBJECTS)
    : [];
  const storedPeriodCount = Number(stored.settings?.periodCount);
  const tasks = Array.isArray(stored.tasks) ? stored.tasks : [];
  const pools = Array.isArray(stored.pools) ? stored.pools : [];
  const quizzes = Array.isArray(stored.quizzes) ? stored.quizzes : [];
  pools.forEach((pool) => {
    pool.memo = typeof pool.memo === "string" ? pool.memo.slice(0, 2000) : "";
  });
  pools.forEach((pool) => {
    const goal = goals.find((item) => item.id === (pool.sourceGoalId || pool.goalId));
    const quiz = quizzes.find((item) => item.id === pool.sourceQuizId);
    if (pool.kind !== "submission") {
      if (quiz?.kind === "submission" || goal?.submissionDate) pool.kind = "submission";
      else if (quiz) pool.kind = "quiz";
    }
  });
  tasks.forEach((task) => {
    task.memo = typeof task.memo === "string" ? task.memo.slice(0, 2000) : "";
    const total = Number(task.total);
    task.total = Number.isSafeInteger(total) && total > 0 ? total : 0;
    task.dailyTodo = task.dailyTodo === true;
    task.dailyTodoCompletedDates = Array.isArray(task.dailyTodoCompletedDates)
      ? task.dailyTodoCompletedDates.filter((date) => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date))
      : [];
    task.carriedToDate = typeof task.carriedToDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(task.carriedToDate)
      ? task.carriedToDate
      : "";
    task.submitted = Boolean(task.submitted);
    if (isSubmissionTask(task, { pools, quizzes, goals })) task.kind = "submission";
    else if (isQuizTask(task, { pools, quizzes })) task.kind = "quiz";
  });
  pools.forEach((pool) => {
    if (pool.scope === "長期計画の提出日" && pool.deadline) {
      pool.scope = formatSubmissionDate(pool.deadline);
    }
  });
  tasks.forEach((task) => {
    if (task.scope !== "長期計画の提出日") return;
    const pool = pools.find((item) => item.id === task.poolId);
    if (pool?.deadline) task.scope = formatSubmissionDate(pool.deadline);
  });
  tasks.forEach((task) => {
    const seconds = Number(task.studySeconds);
    task.studySeconds = Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 0;
    task.studyLogs = (Array.isArray(task.studyLogs) ? task.studyLogs : [])
      .filter((log) => log && typeof log.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(log.date)
        && Number.isSafeInteger(Number(log.seconds)) && Number(log.seconds) >= 0
        && Number.isSafeInteger(Number(log.amount)) && Number(log.amount) >= 0
        && (Number(log.seconds) > 0 || Number(log.amount) > 0))
      .map((log) => ({ date: log.date, seconds: Number(log.seconds), amount: Number(log.amount) }));
  });
  const storedTimer = stored.studyTimer;
  const studyTimer = storedTimer && typeof storedTimer.taskId === "string"
    && tasks.some((task) => task.id === storedTimer.taskId)
    ? {
      taskId: storedTimer.taskId,
      elapsedSeconds: Number.isSafeInteger(Number(storedTimer.elapsedSeconds)) && Number(storedTimer.elapsedSeconds) > 0
        ? Number(storedTimer.elapsedSeconds)
        : 0,
      startedAt: Number.isFinite(Number(storedTimer.startedAt)) && Number(storedTimer.startedAt) > 0
        ? Number(storedTimer.startedAt)
        : null,
      hasStarted: Boolean(storedTimer.hasStarted || storedTimer.startedAt || Number(storedTimer.elapsedSeconds) > 0),
    }
    : null;
  return {
    events,
    goals,
    quizzes,
    pools,
    tasks,
    studyTimer,
    settings: {
      subjects: storedSubjects.length ? storedSubjects : [...DEFAULT_SUBJECTS],
      periodCount: Number.isSafeInteger(storedPeriodCount) && storedPeriodCount >= 1 && storedPeriodCount <= MAX_PERIOD_COUNT
        ? storedPeriodCount
        : DEFAULT_PERIOD_COUNT,
    },
  };
}

export function restoreBackup(backup, createId) {
  const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const isDateKey = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const invalidBackup = () => new Error("対応していない形式のバックアップです。");
  const requiredCollections = ["events", "goals", "quizzes", "pools", "tasks"];
  const state = backup?.state;
  if (!isRecord(backup) || backup.format !== "study-planner-backup" || backup.version !== 1
    || typeof backup.exportedAt !== "string"
    || !Number.isFinite(Date.parse(backup.exportedAt))
    || !isRecord(state)
    || !requiredCollections.every((key) => Array.isArray(state[key])
      && state[key].every((item) => isRecord(item)
        && typeof item.id === "string" && item.id.trim()
        && typeof item.title === "string" && item.title.trim()
        && (item.memo === undefined || typeof item.memo === "string")))
    || !requiredCollections.every((key) => new Set(state[key].map((item) => item.id)).size === state[key].length)
    || !isRecord(state.settings)
    || !Array.isArray(state.settings.subjects)
    || state.settings.subjects.length < 1
    || state.settings.subjects.length > MAX_SUBJECTS
    || state.settings.subjects.some((subject) => typeof subject !== "string"
      || !subject.trim() || subject.length > MAX_SUBJECT_LENGTH)
    || new Set(state.settings.subjects).size !== state.settings.subjects.length
    || !Number.isSafeInteger(state.settings.periodCount)
    || state.settings.periodCount < 1
    || state.settings.periodCount > MAX_PERIOD_COUNT
    || (state.studyTimer !== null && (!isRecord(state.studyTimer)
      || typeof state.studyTimer.taskId !== "string"
      || !state.tasks.some((task) => task.id === state.studyTimer.taskId)
      || !Number.isSafeInteger(state.studyTimer.elapsedSeconds)
      || state.studyTimer.elapsedSeconds < 0
      || (state.studyTimer.startedAt !== null
        && (!Number.isFinite(state.studyTimer.startedAt) || state.studyTimer.startedAt <= 0))
      || typeof state.studyTimer.hasStarted !== "boolean"))
    || state.tasks.some((task) => (task.studyLogs !== undefined
      && (!Array.isArray(task.studyLogs) || task.studyLogs.some((log) => !isRecord(log)
        || !isDateKey(log.date)
        || !Number.isSafeInteger(log.seconds) || log.seconds < 0
        || !Number.isSafeInteger(log.amount) || log.amount < 0
        || (log.seconds === 0 && log.amount === 0))))
      || (task.studySeconds !== undefined
        && (!Number.isSafeInteger(task.studySeconds) || task.studySeconds < 0))
      || (task.dailyTodoCompletedDates !== undefined
        && (!Array.isArray(task.dailyTodoCompletedDates)
          || task.dailyTodoCompletedDates.some((date) => !isDateKey(date))))
      || (task.dailyTodo !== undefined && typeof task.dailyTodo !== "boolean")
      || (task.submitted !== undefined && typeof task.submitted !== "boolean"))) {
    throw invalidBackup();
  }
  return normalizeState(state, createId);
}

export function mergeGuestState(accountState, guestState, createId) {
  const mergeById = (accountItems, guestItems) => {
    const items = new Map(accountItems.map((item) => [item.id, item]));
    guestItems.forEach((item) => items.set(item.id, item));
    return [...items.values()];
  };
  return normalizeState({
    ...accountState,
    events: mergeById(accountState.events, guestState.events),
    goals: mergeById(accountState.goals, guestState.goals),
    quizzes: mergeById(accountState.quizzes, guestState.quizzes),
    pools: mergeById(accountState.pools, guestState.pools),
    tasks: mergeById(accountState.tasks, guestState.tasks),
    studyTimer: guestState.studyTimer || accountState.studyTimer,
    settings: guestState.settings,
  }, createId);
}

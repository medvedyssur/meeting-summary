(() => {
  const MAX_CHARS = 25000;
  const HISTORY_KEY = "konspekt_history_v2";
  const THEME_KEY = "konspekt_theme_v1";
  const MAX_HISTORY = 12;
  const MAX_DIRECT_UPLOAD = 3.6 * 1024 * 1024;
  const MAX_MEDIA_FILE_BYTES = 150 * 1024 * 1024;
  const MAX_AUDIO_CHUNKS = 20;
  const CHUNK_SECONDS = 90;
  const TARGET_SAMPLE_RATE = 16000;

  const TEXT_EXTENSIONS = new Set([".txt", ".md"]);
  const DIRECT_AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".m4a", ".ogg", ".flac", ".webm"]);
  const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".webm"]);

  const PRESETS = {
    friday:
      "Договорились выпустить первую версию в пятницу. Аня подготовит макет, Борис проверит форму.",
    standup: [
      "На утреннем созвоне обсудили подготовку к запуску личного кабинета клиента.",
      "Решили перенести интеграцию с рассылками на следующий спринт, чтобы не тормозить основной релиз.",
      "Ольга до среды обновит тексты на экране регистрации.",
      "Игорь настроит мониторинг ошибок на сервере.",
      "Диме нужно согласовать финальный тарифный план с отделом продаж до конца недели.",
      "Также нужно подготовить короткую инструкцию для поддержки, ответственного выберем позже.",
    ].join(" "),
    notasks: [
      "Обсудили итоги прошлого месяца и посмотрели динамику обращений в поддержку.",
      "Отметили, что после обновления навигации вопросов от новых пользователей стало заметно меньше.",
      "Поделились впечатлениями от конференции и обсудили, какие темы были самыми интересными.",
      "Конкретных решений и задач на этом звонке не ставили, следующая встреча по графику.",
    ].join(" "),
  };

  const el = {
    shell: document.getElementById("app-shell"),
    menuToggle: document.getElementById("menu-toggle"),
    sidebarClose: document.getElementById("sidebar-close"),
    sidebarBackdrop: document.getElementById("sidebar-backdrop"),
    newBtn: document.getElementById("new-btn"),
    themeToggle: document.getElementById("theme-toggle"),
    themeIconMoon: document.getElementById("theme-icon-moon"),
    themeIconSun: document.getElementById("theme-icon-sun"),
    themeLabel: document.getElementById("theme-label"),
    historyGroup: document.getElementById("history-group"),
    historyList: document.getElementById("history-list"),
    historyClear: document.getElementById("history-clear"),
    composerPane: document.getElementById("composer-pane"),
    dropzone: document.getElementById("dropzone"),
    fileInput: document.getElementById("file-input"),
    fileCard: document.getElementById("file-card"),
    fileKindIcon: document.getElementById("file-kind-icon"),
    fileName: document.getElementById("file-name"),
    fileSub: document.getElementById("file-sub"),
    fileRemove: document.getElementById("file-remove"),
    input: document.getElementById("transcript-input"),
    meetingDate: document.getElementById("meeting-date-input"),
    validationError: document.getElementById("validation-error"),
    charCounter: document.getElementById("char-counter"),
    clearBtn: document.getElementById("clear-btn"),
    submitBtn: document.getElementById("submit-btn"),
    submitLabel: document.getElementById("submit-label"),
    outputPane: document.getElementById("output-pane"),
    outputStatusBadge: document.getElementById("output-status-badge"),
    stateEmpty: document.getElementById("state-empty"),
    stateLoading: document.getElementById("state-loading"),
    stateError: document.getElementById("state-error"),
    stateResult: document.getElementById("state-result"),
    loadingText: document.getElementById("loading-text"),
    loadingDetail: document.getElementById("loading-detail"),
    pipelineSteps: document.getElementById("pipeline-steps"),
    errorMessage: document.getElementById("error-message"),
    retryBtn: document.getElementById("retry-btn"),
    copyBtn: document.getElementById("copy-btn"),
    copyLabel: document.getElementById("copy-label"),
    resultSummary: document.getElementById("result-summary"),
    resultTasks: document.getElementById("result-tasks"),
    tasksCount: document.getElementById("tasks-count"),
    noTasksNotice: document.getElementById("no-tasks-notice"),
  };

  let isLoading = false;
  let lastResult = null;
  let copyTimer = null;
  let attachedMedia = null; // { file, isVideo, transcribed: boolean }
  let activePreset = null;
  let activeHistoryId = null;

  function getLocalIsoDate() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function getExtension(name) {
    const idx = name.lastIndexOf(".");
    return idx === -1 ? "" : name.slice(idx).toLowerCase();
  }

  function isTextFile(file) {
    const ext = getExtension(file.name || "");
    return TEXT_EXTENSIONS.has(ext) || (file.type && file.type.startsWith("text/"));
  }

  function isVideoFile(file) {
    const ext = getExtension(file.name || "");
    return (file.type && file.type.startsWith("video/")) || ext === ".mp4" || ext === ".mov";
  }

  function isMediaFile(file) {
    const ext = getExtension(file.name || "");
    return (
      (file.type && (file.type.startsWith("audio/") || file.type.startsWith("video/"))) ||
      DIRECT_AUDIO_EXTENSIONS.has(ext) ||
      VIDEO_EXTENSIONS.has(ext)
    );
  }

  function formatNumber(num) {
    return num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} Б`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  }

  function formatTasksCount(count) {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) return `${count} задача`;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} задачи`;
    return `${count} задач`;
  }

  function applyTheme(theme) {
    const next = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    el.themeIconMoon.hidden = next === "dark";
    el.themeIconSun.hidden = next === "light";
    el.themeLabel.textContent = next === "dark" ? "Светлая тема" : "Тёмная тема";
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Ignore storage error
    }
  }

  function closeSidebar() {
    el.shell.classList.remove("sidebar-open");
  }

  function setViewState(mode) {
    el.stateEmpty.hidden = mode !== "empty";
    el.stateLoading.hidden = mode !== "loading";
    el.stateError.hidden = mode !== "error";
    el.stateResult.hidden = mode !== "result";
    el.copyBtn.hidden = mode !== "result";
    el.outputPane.setAttribute("aria-busy", mode === "loading" ? "true" : "false");
    if (mode !== "result") {
      el.outputStatusBadge.hidden = true;
    }
  }

  function setPipelineStep(activeStep, showPipeline, detailText = "") {
    el.pipelineSteps.hidden = !showPipeline;
    const order = ["extract", "transcribe", "summarize"];
    const activeIdx = order.indexOf(activeStep);
    el.pipelineSteps.querySelectorAll(".pipe-step").forEach((node) => {
      const idx = order.indexOf(node.getAttribute("data-step"));
      node.classList.toggle("is-done", idx < activeIdx);
      node.classList.toggle("is-active", idx === activeIdx);
    });
    if (detailText) {
      el.loadingDetail.textContent = detailText;
      el.loadingDetail.hidden = false;
    } else {
      el.loadingDetail.hidden = true;
    }
  }

  function updateSubmitLabel() {
    if (isLoading) {
      el.submitLabel.textContent = "Обработка…";
      return;
    }
    if (attachedMedia && !attachedMedia.transcribed) {
      el.submitLabel.textContent = "Расшифровать и разобрать";
    } else {
      el.submitLabel.textContent = "Разобрать встречу";
    }
  }

  function setLoading(active) {
    isLoading = active;
    el.submitBtn.disabled = active;
    el.submitBtn.classList.toggle("is-loading", active);
    el.retryBtn.disabled = active;
    el.fileRemove.disabled = active;
    updateSubmitLabel();
  }

  function showValidationError(message) {
    el.validationError.textContent = message;
    el.validationError.hidden = false;
    el.input.classList.add("is-invalid");
  }

  function clearValidationError() {
    el.validationError.textContent = "";
    el.validationError.hidden = true;
    el.input.classList.remove("is-invalid");
  }

  function updateInputMeta() {
    const length = el.input.value.length;
    el.charCounter.textContent = `${formatNumber(length)} / ${formatNumber(MAX_CHARS)}`;
    el.charCounter.classList.toggle("is-over", length > MAX_CHARS);
    el.clearBtn.hidden = length === 0 && !attachedMedia;
    updateSubmitLabel();
  }

  function setActivePreset(key) {
    activePreset = key;
    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.getAttribute("data-preset") === key);
    });
  }

  function renderFileCard() {
    if (!attachedMedia) {
      el.fileCard.hidden = true;
      el.dropzone.hidden = false;
      updateInputMeta();
      return;
    }

    el.dropzone.hidden = true;
    el.fileCard.hidden = false;
    el.fileName.textContent = attachedMedia.file.name;

    const kindLabel = attachedMedia.isVideo ? "Видео" : "Аудио";
    const statusLabel = attachedMedia.transcribed ? "расшифровано" : "готово к расшифровке";
    el.fileSub.textContent = `${kindLabel} — ${formatBytes(attachedMedia.file.size)} — ${statusLabel}`;

    el.fileKindIcon.classList.toggle("is-video", attachedMedia.isVideo);
    el.fileKindIcon.textContent = "";
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");

    if (attachedMedia.isVideo) {
      const rect = document.createElementNS(svgNS, "rect");
      rect.setAttribute("x", "2");
      rect.setAttribute("y", "6");
      rect.setAttribute("width", "14");
      rect.setAttribute("height", "12");
      rect.setAttribute("rx", "2");
      const poly = document.createElementNS(svgNS, "path");
      poly.setAttribute("d", "m16 10 6-3v10l-6-3Z");
      svg.appendChild(rect);
      svg.appendChild(poly);
    } else {
      const path = document.createElementNS(svgNS, "path");
      path.setAttribute("d", "M9 18V5l12-2v13");
      const c1 = document.createElementNS(svgNS, "circle");
      c1.setAttribute("cx", "6");
      c1.setAttribute("cy", "18");
      c1.setAttribute("r", "3");
      const c2 = document.createElementNS(svgNS, "circle");
      c2.setAttribute("cx", "18");
      c2.setAttribute("cy", "16");
      c2.setAttribute("r", "3");
      svg.appendChild(path);
      svg.appendChild(c1);
      svg.appendChild(c2);
    }
    el.fileKindIcon.appendChild(svg);
    updateInputMeta();
  }

  function clearAttachedMedia() {
    attachedMedia = null;
    el.fileInput.value = "";
    renderFileCard();
  }

  function renderResult(data, sourceLabel = "") {
    lastResult = data;
    el.resultSummary.textContent = data.summary || "";
    el.resultTasks.textContent = "";

    if (sourceLabel) {
      el.outputStatusBadge.textContent = sourceLabel;
      el.outputStatusBadge.hidden = false;
    } else {
      el.outputStatusBadge.hidden = true;
    }

    const tasks = Array.isArray(data.tasks) ? data.tasks : [];
    if (tasks.length === 0) {
      el.tasksCount.hidden = true;
      el.resultTasks.hidden = true;
      el.noTasksNotice.hidden = false;
    } else {
      el.tasksCount.textContent = formatTasksCount(tasks.length);
      el.tasksCount.hidden = false;
      el.resultTasks.hidden = false;
      el.noTasksNotice.hidden = true;

      tasks.forEach((task, index) => {
        const li = document.createElement("li");
        li.className = "task-item";

        const checkboxId = `task-check-${index}`;
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.id = checkboxId;
        checkbox.className = "task-checkbox";
        checkbox.addEventListener("change", () => {
          li.classList.toggle("is-done", checkbox.checked);
        });

        const body = document.createElement("div");
        body.className = "task-body";

        const desc = document.createElement("label");
        desc.htmlFor = checkboxId;
        desc.className = "task-description";
        desc.textContent = task.description;
        body.appendChild(desc);

        const hasAssignee = Boolean(task.assignee && String(task.assignee).trim());
        const hasDeadline = Boolean(task.deadline && String(task.deadline).trim());

        if (hasAssignee || hasDeadline) {
          const meta = document.createElement("div");
          meta.className = "task-meta";

          if (hasAssignee) {
            const badge = document.createElement("span");
            badge.className = "badge badge-assignee";
            badge.textContent = `Ответственный: ${task.assignee}`;
            meta.appendChild(badge);
          }

          if (hasDeadline) {
            const badge = document.createElement("span");
            badge.className = "badge badge-deadline";
            badge.textContent = `Срок: ${task.deadline}`;
            meta.appendChild(badge);
          }

          body.appendChild(meta);
        }

        li.appendChild(checkbox);
        li.appendChild(body);
        el.resultTasks.appendChild(li);
      });
    }

    setViewState("result");
  }

  function showError(message) {
    el.errorMessage.textContent = message;
    setViewState("error");
  }

  function buildCopyText(data) {
    const lines = ["Резюме встречи", data.summary, "", "Задачи"];
    const tasks = Array.isArray(data.tasks) ? data.tasks : [];

    if (tasks.length === 0) {
      lines.push("На этой встрече задачи не обсуждались.");
    } else {
      tasks.forEach((task) => {
        const prefix = task.assignee ? `${task.assignee} — ` : "";
        const suffix = task.deadline ? ` (срок: ${task.deadline})` : "";
        lines.push(`• ${prefix}${task.description}${suffix}`);
      });
    }
    return lines.join("\n");
  }

  async function copyResult() {
    if (!lastResult) return;
    const text = buildCopyText(lastResult);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const helper = document.createElement("textarea");
      helper.value = text;
      helper.setAttribute("readonly", "");
      helper.style.position = "fixed";
      helper.style.opacity = "0";
      document.body.appendChild(helper);
      helper.select();
      document.execCommand("copy");
      document.body.removeChild(helper);
    }

    el.copyBtn.classList.add("is-copied");
    el.copyLabel.textContent = "Скопировано";
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      el.copyBtn.classList.remove("is-copied");
      el.copyLabel.textContent = "Скопировать итог";
    }, 2000);
  }

  function loadHistory() {
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveHistory(items) {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, MAX_HISTORY)));
    } catch {
      // Ignore quota errors
    }
  }

  function getSelectedMeetingDate() {
    return (el.meetingDate && el.meetingDate.value) || getLocalIsoDate();
  }

  function addHistoryEntry(transcript, result, sourceKind, meetingDate) {
    const items = loadHistory();
    const previewBase = result.summary || transcript.slice(0, 100);
    const id = Date.now();
    const tasksCount = Array.isArray(result.tasks) ? result.tasks.length : 0;
    const entry = {
      id,
      sourceKind: sourceKind || "Текст",
      meetingDate: meetingDate || getSelectedMeetingDate(),
      tasksCount,
      timestamp: new Date().toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }),
      preview: previewBase.length > 96 ? `${previewBase.slice(0, 93)}…` : previewBase,
      transcript,
      result,
    };
    const next = [
      entry,
      ...items.filter(
        (i) => !(i.transcript === transcript && (i.meetingDate || "") === (entry.meetingDate || ""))
      ),
    ].slice(0, MAX_HISTORY);
    activeHistoryId = id;
    saveHistory(next);
    renderHistory();
  }

  function renderHistory() {
    const items = loadHistory();
    el.historyGroup.hidden = items.length === 0;
    if (items.length === 0) return;

    el.historyList.textContent = "";
    items.forEach((entry) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "history-btn";
      if (activeHistoryId !== null && entry.id === activeHistoryId) {
        btn.classList.add("is-active");
      }

      const title = document.createElement("span");
      title.className = "history-title-text";
      title.textContent = entry.preview;

      const meta = document.createElement("span");
      meta.className = "history-meta";
      const kindSpan = document.createElement("span");
      kindSpan.textContent = entry.sourceKind || "Текст";
      const countVal =
        typeof entry.tasksCount === "number"
          ? entry.tasksCount
          : entry.result && Array.isArray(entry.result.tasks)
            ? entry.result.tasks.length
            : 0;
      const tasksSpan = document.createElement("span");
      tasksSpan.textContent = countVal > 0 ? formatTasksCount(countVal) : "без задач";
      const timeSpan = document.createElement("span");
      timeSpan.textContent = entry.timestamp;
      meta.appendChild(kindSpan);
      meta.appendChild(tasksSpan);
      meta.appendChild(timeSpan);

      btn.appendChild(title);
      btn.appendChild(meta);
      btn.addEventListener("click", () => {
        clearAttachedMedia();
        const matchingPreset = Object.keys(PRESETS).find(
          (key) => PRESETS[key] === entry.transcript
        );
        setActivePreset(matchingPreset || null);
        activeHistoryId = entry.id;
        if (el.meetingDate) {
          el.meetingDate.value = entry.meetingDate || getLocalIsoDate();
        }
        el.input.value = entry.transcript;
        clearValidationError();
        updateInputMeta();
        renderResult(entry.result, entry.sourceKind || "Текст");
        renderHistory();
        closeSidebar();
      });

      li.appendChild(btn);
      el.historyList.appendChild(li);
    });
  }

  /* Pure JS 16-bit PCM WAV Encoder */
  function encodeWav(samples, sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);

    function writeString(offset, str) {
      for (let i = 0; i < str.length; i += 1) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    }

    writeString(0, "RIFF");
    view.setUint32(4, 36 + samples.length * 2, true);
    writeString(8, "WAVE");
    writeString(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, "data");
    view.setUint32(40, samples.length * 2, true);

    let offset = 44;
    for (let i = 0; i < samples.length; i += 1) {
      const clamped = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7FFF, true);
      offset += 2;
    }

    return new Blob([buffer], { type: "audio/wav" });
  }

  async function extractWavChunks(file) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx || !window.OfflineAudioContext) {
      throw new Error("Браузер не поддерживает обработку аудиодорожки.");
    }

    const arrayBuffer = await file.arrayBuffer();
    const audioCtx = new AudioCtx();
    let decoded;
    try {
      decoded = await audioCtx.decodeAudioData(arrayBuffer);
    } finally {
      if (typeof audioCtx.close === "function") {
        audioCtx.close().catch(() => {});
      }
    }

    const duration = decoded.duration;
    const frameCount = Math.max(1, Math.ceil(duration * TARGET_SAMPLE_RATE));
    const offline = new OfflineAudioContext(1, frameCount, TARGET_SAMPLE_RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    const mono = rendered.getChannelData(0);

    const chunkSamples = CHUNK_SECONDS * TARGET_SAMPLE_RATE;
    const chunks = [];
    for (let start = 0; start < mono.length; start += chunkSamples) {
      const slice = mono.subarray(start, Math.min(mono.length, start + chunkSamples));
      chunks.push(encodeWav(slice, TARGET_SAMPLE_RATE));
    }
    return chunks;
  }

  async function uploadChunkForTranscription(blob, filename) {
    const formData = new FormData();
    formData.append("file", blob, filename);

    const response = await fetch("/api/transcribe", {
      method: "POST",
      body: formData,
    });

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      const msg =
        (data && typeof data.detail === "string" && data.detail) ||
        "Не удалось расшифровать аудиофрагмент.";
      throw new Error(msg);
    }

    if (!data || typeof data.text !== "string" || !data.text.trim()) {
      throw new Error("Сервис расшифровки вернул пустой текст.");
    }

    return data.text.trim();
  }

  async function transcribeAttachedMedia(media) {
    const { file, isVideo } = media;
    const ext = getExtension(file.name || "");
    const canUploadDirect =
      !isVideo &&
      file.size <= MAX_DIRECT_UPLOAD &&
      DIRECT_AUDIO_EXTENSIONS.has(ext);

    if (canUploadDirect) {
      el.loadingText.textContent = "Расшифровываем аудиозапись…";
      setPipelineStep("transcribe", true, `Файл: ${file.name}`);
      return await uploadChunkForTranscription(file, file.name);
    }

    el.loadingText.textContent = isVideo
      ? "Извлекаем звук из видеозаписи…"
      : "Подготавливаем аудио для расшифровки…";
    setPipelineStep("extract", true, "Обработка выполняется прямо в браузере.");

    let chunks;
    try {
      chunks = await extractWavChunks(file);
    } catch {
      if (file.size <= MAX_DIRECT_UPLOAD && (DIRECT_AUDIO_EXTENSIONS.has(ext) || VIDEO_EXTENSIONS.has(ext))) {
        el.loadingText.textContent = "Отправляем запись на расшифровку…";
        setPipelineStep("transcribe", true, `Файл: ${file.name}`);
        return await uploadChunkForTranscription(file, file.name);
      }
      throw new Error(
        "Не удалось извлечь звук из этого файла. Попробуйте MP3, WAV, M4A или видео MP4/WEBM до 4 МБ."
      );
    }

    if (chunks.length > MAX_AUDIO_CHUNKS) {
      throw new Error(
        `Запись слишком длинная (${chunks.length} фрагментов). Максимум — ${MAX_AUDIO_CHUNKS} фрагментов (~30 минут).`
      );
    }

    const parts = [];
    for (let i = 0; i < chunks.length; i += 1) {
      el.loadingText.textContent =
        chunks.length > 1
          ? `Расшифровываем фрагмент ${i + 1} из ${chunks.length}…`
          : "Расшифровываем речь…";
      setPipelineStep(
        "transcribe",
        true,
        chunks.length > 1 ? `Длинная запись разбита на ${chunks.length} части.` : `Файл: ${file.name}`
      );
      const chunkText = await uploadChunkForTranscription(chunks[i], `part-${i + 1}.wav`);
      parts.push(chunkText);
    }

    return parts.join(" ").trim();
  }

  async function runSummarize(transcript, sourceKind, hasPipeline) {
    el.loadingText.textContent = "Составляем резюме и выделяем задачи…";
    setPipelineStep("summarize", hasPipeline);

    const meetingDate = getSelectedMeetingDate();
    const response = await fetch("/api/summarize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        transcript,
        meeting_date: meetingDate,
      }),
    });

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      const msg =
        (data && typeof data.detail === "string" && data.detail) ||
        "Сервер вернул ошибку. Попробуйте повторить запрос.";
      throw new Error(msg);
    }

    if (!data || typeof data.summary !== "string") {
      throw new Error("Получен неожиданный ответ от сервера. Попробуйте повторить запрос.");
    }

    renderResult(data, sourceKind);
    addHistoryEntry(transcript, data, sourceKind, meetingDate);
  }

  async function handleSubmit() {
    if (isLoading) return;

    const needsTranscription = Boolean(attachedMedia && !attachedMedia.transcribed);
    const currentText = el.input.value;

    if (!needsTranscription && !currentText.trim()) {
      showValidationError("Введите текст встречи или прикрепите аудио/видеофайл.");
      el.input.focus();
      return;
    }

    if (!needsTranscription && currentText.trim().length > MAX_CHARS) {
      showValidationError(
        `Текст слишком длинный. Сократите расшифровку до ${formatNumber(MAX_CHARS)} символов.`
      );
      el.input.focus();
      return;
    }

    clearValidationError();
    setLoading(true);
    setViewState("loading");

    const sourceKind = attachedMedia
      ? attachedMedia.isVideo
        ? "Видео"
        : "Аудио"
      : "Текст";

    try {
      let transcript = currentText;
      if (needsTranscription) {
        transcript = await transcribeAttachedMedia(attachedMedia);
        attachedMedia.transcribed = true;
        renderFileCard();
        el.input.value = transcript;
        updateInputMeta();

        if (transcript.length > MAX_CHARS) {
          throw new Error(
            `Расшифровка получилась слишком длинной (${formatNumber(transcript.length)} символов). Сократите её до ${formatNumber(MAX_CHARS)} символов и нажмите «Разобрать встречу».`
          );
        }
      }

      await runSummarize(transcript, sourceKind, needsTranscription);
    } catch (err) {
      const msg =
        err && typeof err.message === "string" && err.message
          ? err.message
          : "Не удалось отправить запрос на сервер. Проверьте подключение и повторите попытку.";
      showError(msg);
    } finally {
      setLoading(false);
    }
  }

  function handleSelectedFile(file) {
    if (!file) return;
    clearValidationError();

    if (isTextFile(file)) {
      if (file.size > 2 * 1024 * 1024) {
        showValidationError("Текстовый файл слишком большой (максимум 2 МБ).");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        clearAttachedMedia();
        setActivePreset(null);
        el.input.value = typeof reader.result === "string" ? reader.result : "";
        updateInputMeta();
        el.input.focus();
      };
      reader.onerror = () => {
        showValidationError("Не удалось прочитать текстовый файл. Используйте кодировку UTF-8.");
      };
      reader.readAsText(file, "utf-8");
      return;
    }

    if (isMediaFile(file)) {
      if (file.size > MAX_MEDIA_FILE_BYTES) {
        showValidationError("Файл слишком большой. Максимальный размер — 150 МБ.");
        return;
      }
      setActivePreset(null);
      attachedMedia = {
        file,
        isVideo: isVideoFile(file),
        transcribed: false,
      };
      el.input.value = "";
      renderFileCard();
      return;
    }

    showValidationError("Поддерживаются текстовые (.txt, .md), аудио- и видеофайлы.");
  }

  function resetWorkspace() {
    clearAttachedMedia();
    setActivePreset(null);
    activeHistoryId = null;
    if (el.meetingDate) {
      el.meetingDate.value = getLocalIsoDate();
    }
    el.input.value = "";
    lastResult = null;
    clearValidationError();
    updateInputMeta();
    renderHistory();
    setViewState("empty");
    closeSidebar();
    el.input.focus();
  }

  // Event listeners
  el.submitBtn.addEventListener("click", handleSubmit);
  el.retryBtn.addEventListener("click", handleSubmit);
  el.copyBtn.addEventListener("click", copyResult);
  el.newBtn.addEventListener("click", resetWorkspace);
  el.clearBtn.addEventListener("click", resetWorkspace);
  el.fileRemove.addEventListener("click", clearAttachedMedia);

  el.input.addEventListener("input", () => {
    if (el.input.value.trim()) {
      clearValidationError();
    }
    if (attachedMedia && !attachedMedia.transcribed && el.input.value.trim()) {
      clearAttachedMedia();
    }
    updateInputMeta();
  });

  el.input.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      handleSubmit();
    }
  });

  el.dropzone.addEventListener("click", () => {
    el.fileInput.value = "";
    el.fileInput.click();
  });

  el.dropzone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      el.fileInput.value = "";
      el.fileInput.click();
    }
  });

  el.fileInput.addEventListener("change", () => {
    const file = el.fileInput.files && el.fileInput.files[0];
    handleSelectedFile(file);
  });

  ["dragenter", "dragover"].forEach((evt) => {
    el.composerPane.addEventListener(evt, (event) => {
      event.preventDefault();
      el.composerPane.classList.add("is-dragging");
    });
  });

  ["dragleave", "drop"].forEach((evt) => {
    el.composerPane.addEventListener(evt, (event) => {
      event.preventDefault();
      if (evt === "drop" || !el.composerPane.contains(event.relatedTarget)) {
        el.composerPane.classList.remove("is-dragging");
      }
    });
  });

  el.composerPane.addEventListener("drop", (event) => {
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (file) handleSelectedFile(file);
  });

  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-preset");
      if (!key || !PRESETS[key]) return;
      clearAttachedMedia();
      setActivePreset(key);
      const presetText = PRESETS[key];
      el.input.value = presetText;
      clearValidationError();
      updateInputMeta();

      const currentMeetingDate = getSelectedMeetingDate();
      const saved = loadHistory().find(
        (item) =>
          item.transcript === presetText &&
          (!item.meetingDate || item.meetingDate === currentMeetingDate)
      );
      if (saved && saved.result) {
        activeHistoryId = saved.id;
        renderResult(saved.result, saved.sourceKind || "Текст");
      } else {
        activeHistoryId = null;
        lastResult = null;
        setViewState("empty");
      }
      renderHistory();
      closeSidebar();
      el.input.focus();
    });
  });

  el.historyClear.addEventListener("click", () => {
    activeHistoryId = null;
    saveHistory([]);
    renderHistory();
  });

  el.themeToggle.addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    applyTheme(current === "dark" ? "light" : "dark");
  });

  el.menuToggle.addEventListener("click", () => {
    el.shell.classList.add("sidebar-open");
  });

  el.sidebarClose.addEventListener("click", closeSidebar);
  el.sidebarBackdrop.addEventListener("click", closeSidebar);

  // Init
  let savedTheme = "dark";
  try {
    savedTheme = localStorage.getItem(THEME_KEY) || "dark";
  } catch {
    savedTheme = "dark";
  }
  applyTheme(savedTheme);
  if (el.meetingDate) {
    el.meetingDate.value = getLocalIsoDate();
  }
  updateInputMeta();
  renderHistory();
  setViewState("empty");
})();

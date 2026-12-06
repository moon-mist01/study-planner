export function escapeMarkdownHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function renderInline(raw) {
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|~~[^~]+~~|\[[^\]]+\]\([^\s)]+\)|\*[^*]+\*|_[^_]+_)/g;
  let result = "";
  let previousIndex = 0;
  for (const match of raw.matchAll(pattern)) {
    result += escapeMarkdownHtml(raw.slice(previousIndex, match.index));
    const token = match[0];
    if (token.startsWith("`")) {
      result += `<code>${escapeMarkdownHtml(token.slice(1, -1))}</code>`;
    } else if (token.startsWith("**")) {
      result += `<strong>${escapeMarkdownHtml(token.slice(2, -2))}</strong>`;
    } else if (token.startsWith("~~")) {
      result += `<del>${escapeMarkdownHtml(token.slice(2, -2))}</del>`;
    } else if (token.startsWith("[")) {
      const link = token.match(/^\[([^\]]+)\]\(([^\s)]+)\)$/);
      if (link) {
        const url = link[2];
        const safeUrl = /^(https?:\/\/|mailto:)/i.test(url) ? url : "";
        if (safeUrl) {
          result += `<a href="${escapeMarkdownHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeMarkdownHtml(link[1])}</a>`;
        } else {
          result += escapeMarkdownHtml(link[0]);
        }
      }
    } else {
      result += `<em>${escapeMarkdownHtml(token.slice(1, -1))}</em>`;
    }
    previousIndex = match.index + token.length;
  }
  return result + escapeMarkdownHtml(raw.slice(previousIndex));
}

export function setupMarkdownEditor(textarea) {
  if (!(textarea instanceof HTMLElement)) return;
  const editor = textarea.closest(".markdown-editor");
  if (!editor) return;

  const toolbar = editor.querySelector("[data-markdown-toolbar]");
  const preview = editor.querySelector("[data-markdown-preview]");

  function replaceSelection(prefix, suffix = "", placeholder = "テキスト") {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = textarea.value.slice(start, end) || placeholder;
    const replacement = `${prefix}${selected}${suffix}`;
    textarea.setRangeText(replacement, start, end, "end");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.focus();
  }

  function prefixLines(prefix, placeholder = "項目") {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const lineStart = textarea.value.lastIndexOf("\n", start - 1) + 1;
    const nextLineBreak = textarea.value.indexOf("\n", end);
    const lineEnd = nextLineBreak === -1 ? textarea.value.length : nextLineBreak;
    const selected = textarea.value.slice(lineStart, lineEnd);
    const content = selected.trim() ? selected : placeholder;
    const replacement = content.split("\n").map((line, lineIndex) => {
      const orderedPrefix = typeof prefix === "function" ? prefix(lineIndex) : prefix;
      return `${orderedPrefix}${line}`;
    }).join("\n");
    textarea.setRangeText(replacement, lineStart, lineEnd, "end");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.focus();
  }

  toolbar?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-markdown-command]");
    if (!button) return;
    event.preventDefault();

    switch (button.dataset.markdownCommand) {
      case "heading": replaceSelection("### ", "", "見出し"); break;
      case "bold": replaceSelection("**", "**", "太字"); break;
      case "italic": replaceSelection("*", "*", "斜体"); break;
      case "quote": prefixLines("> ", "引用"); break;
      case "ul": prefixLines("- ", "項目"); break;
      case "ol": prefixLines((index) => `${index + 1}. `, "項目"); break;
      case "link": replaceSelection("[", "](https://example.com)", "リンク名"); break;
      case "code": {
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const selected = textarea.value.slice(start, end);
        if (selected.includes("\n") || !selected) {
          replaceSelection("```\n", "\n```", "コード");
        } else {
          replaceSelection("`", "`", "コード");
        }
        break;
      }
      case "preview": {
        if (preview) {
          const isPreviewVisible = !preview.hidden;
          preview.hidden = isPreviewVisible;
          textarea.hidden = !isPreviewVisible;
          preview.innerHTML = renderMarkdown(textarea.value);
          button.setAttribute("aria-pressed", String(!isPreviewVisible));
        }
        break;
      }
    }
  });

  textarea.addEventListener("input", () => {
    if (preview && !preview.hidden) preview.innerHTML = renderMarkdown(textarea.value);
  });
}

export function renderMarkdown(markdown) {
  const source = String(markdown ?? "").replace(/\r\n?/g, "\n");
  if (!source.trim()) return "";

  const lines = source.split("\n");
  const output = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (!line.trim()) {
      index += 1;
      continue;
    }

    if (/^```/.test(line.trim())) {
      index += 1;
      const code = [];
      while (index < lines.length && !/^```/.test(lines[index].trim())) {
        code.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      output.push(`<pre><code>${escapeMarkdownHtml(code.join("\n"))}</code></pre>`);
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      output.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ""));
        index += 1;
      }
      output.push(`<blockquote>${renderMarkdown(quote.join("\n"))}</blockquote>`);
      continue;
    }

    if (/^\s*([-*+]\s+)/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*([-*+]\s+)/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*[-*+]\s+/, ""));
        index += 1;
      }
      output.push(`<ul>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`);
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*\d+[.)]\s+/, ""));
        index += 1;
      }
      output.push(`<ol>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ol>`);
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      output.push("<hr>");
      index += 1;
      continue;
    }

    const paragraph = [];
    while (index < lines.length && lines[index].trim()
      && !/^#{1,3}\s+/.test(lines[index])
      && !/^\s*>/.test(lines[index])
      && !/^\s*([-*+]\s+)/.test(lines[index])
      && !/^\s*\d+[.)]\s+/.test(lines[index])
      && !/^```/.test(lines[index].trim())
      && !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[index].trim())) {
      paragraph.push(lines[index]);
      index += 1;
    }
    output.push(`<p>${paragraph.map(renderInline).join("<br>")}</p>`);
  }

  return output.join("\n");
}

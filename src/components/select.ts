import "./select.css";

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  id: string;
  label: string;
  value: string;
  options: SelectOption[];
}

const escape = (text: string): string => text.replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);

export function renderSelect({ id, label, value, options }: SelectProps): string {
  const selected = options.find((option) => option.value === value) ?? options[0];
  return `<div class="app-select" data-select="${escape(id)}">
    <span class="app-select-label" id="${escape(id)}-label">${escape(label)}</span>
    <div class="app-select-control">
      <button id="${escape(id)}" class="app-select-trigger" type="button" role="combobox" aria-labelledby="${escape(id)}-label ${escape(id)}-value" aria-haspopup="listbox" aria-expanded="false" aria-controls="${escape(id)}-list">
        <span id="${escape(id)}-value" class="app-select-value">${escape(selected?.label ?? "")}</span>
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <div id="${escape(id)}-list" class="app-select-menu" role="listbox" aria-labelledby="${escape(id)}-label" hidden>
        ${options.map((option, index) => `<div id="${escape(id)}-option-${index}" class="app-select-option" role="option" aria-selected="${option.value === selected?.value}" data-value="${escape(option.value)}"><span>${escape(option.label)}</span><span class="app-select-check" aria-hidden="true">✓</span></div>`).join("")}
      </div>
    </div>
  </div>`;
}

let listeners: AbortController | undefined;

/** Rebind after rendering; abort document listeners belonging to the previous view. */
export function bindSelects(root: HTMLElement, onChange: (id: string, value: string) => void): void {
  listeners?.abort();
  listeners = new AbortController();
  const { signal } = listeners;
  root.querySelectorAll<HTMLElement>("[data-select]").forEach((select) => {
    const trigger = select.querySelector<HTMLButtonElement>(".app-select-trigger")!;
    const menu = select.querySelector<HTMLElement>(".app-select-menu")!;
    const options = [...menu.querySelectorAll<HTMLElement>("[role=option]")];
    let active = Math.max(0, options.findIndex((option) => option.getAttribute("aria-selected") === "true"));
    let search = "";
    let lastKeyAt = 0;
    const highlight = (index: number) => {
      active = index;
      options.forEach((option, i) => option.classList.toggle("highlighted", i === active));
      if (options[active]) {
        trigger.setAttribute("aria-activedescendant", options[active].id);
        options[active].scrollIntoView({ block: "nearest" });
      }
    };
    const close = () => {
      menu.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      trigger.removeAttribute("aria-activedescendant");
    };
    const open = () => {
      menu.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      highlight(active);
    };
    const choose = (option: HTMLElement) => {
      close();
      onChange(select.dataset.select!, option.dataset.value!);
      // The callback may replace the view. Restore focus to the new trigger.
      document.getElementById(trigger.id)?.focus({ preventScroll: true });
    };
    trigger.addEventListener("click", () => menu.hidden ? open() : close(), { signal });
    menu.addEventListener("mousedown", (event) => event.preventDefault(), { signal });
    menu.addEventListener("click", (event) => {
      const option = (event.target as HTMLElement).closest<HTMLElement>("[role=option]");
      if (option) choose(option);
    }, { signal });
    trigger.addEventListener("blur", close, { signal });
    document.addEventListener("pointerdown", (event) => {
      if (!select.contains(event.target as Node)) close();
    }, { signal });
    trigger.addEventListener("keydown", (event) => {
      if (event.key === "Tab" || event.key === "Escape") {
        close();
        return;
      }
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const wasClosed = menu.hidden;
        if (wasClosed) open();
        if (event.key === "Home") highlight(0);
        else if (event.key === "End") highlight(options.length - 1);
        else if (!wasClosed) highlight((active + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        if (menu.hidden) open();
        else if (options[active]) choose(options[active]);
      } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        const now = Date.now();
        search = (now - lastKeyAt > 700 ? "" : search) + event.key.toLocaleLowerCase();
        lastKeyAt = now;
        if (menu.hidden) open();
        const match = options.findIndex((option) => option.textContent?.trim().toLocaleLowerCase().startsWith(search));
        if (match >= 0) highlight(match);
      }
    }, { signal });
  });
}

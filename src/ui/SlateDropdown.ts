export interface SlateDropdownOption {
  value: string;
  label: string;
  subtitle?: string;
  icon?: string;
}

export interface SlateDropdownConfig {
  id: string;
  ariaLabel: string;
  placeholder?: string;
  options: readonly SlateDropdownOption[];
  initialValue?: string;
  onChange: (value: string) => void;
}

let activeOpenDropdown: SlateDropdown | null = null;

function makeIcon(name: string, extraClass = ''): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = `material-symbols-outlined${extraClass ? ` ${extraClass}` : ''}`;
  span.setAttribute('aria-hidden', 'true');
  span.textContent = name;
  return span;
}

/**
 * Custom carved-slate & ice arcade dropdown matching Glicesando's UI system.
 * Uses a fixed-position body portal for the menu so mobile landscape `overflow: hidden`
 * containers never clip options, and auto-flips upward when near the viewport bottom.
 */
export class SlateDropdown {
  readonly root: HTMLDivElement;
  private readonly triggerBtn: HTMLButtonElement;
  private readonly triggerIconEl: HTMLSpanElement;
  private readonly triggerLabelEl: HTMLSpanElement;
  private readonly chevronEl: HTMLSpanElement;
  private readonly menuEl: HTMLDivElement;
  private readonly optionEls = new Map<string, HTMLButtonElement>();

  private readonly options: readonly SlateDropdownOption[];
  private readonly placeholder: string;
  private readonly onChange: (value: string) => void;

  private currentValue = '';
  private isOpen = false;

  private readonly handleOutsidePointer = (e: PointerEvent) => {
    if (!this.isOpen) return;
    const target = e.target as Node | null;
    if (
      target &&
      (this.root.contains(target) || this.menuEl.contains(target))
    ) {
      return;
    }
    this.close();
  };

  private readonly handleKeyDown = (e: KeyboardEvent) => {
    if (!this.isOpen) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      this.triggerBtn.focus();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = this.options.findIndex((o) => o.value === this.currentValue);
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const nextIdx =
        idx < 0
          ? 0
          : (idx + delta + this.options.length) % this.options.length;
      const nextOpt = this.options[nextIdx];
      if (nextOpt) {
        this.selectValue(nextOpt.value, true);
      }
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      this.close();
    }
  };

  private readonly handleViewportChange = () => {
    if (this.isOpen) {
      this.positionMenu();
    }
  };

  constructor(config: SlateDropdownConfig) {
    this.options = config.options;
    this.placeholder = config.placeholder ?? 'Select...';
    this.onChange = config.onChange;

    this.root = document.createElement('div');
    this.root.className = 'slate-dropdown';

    this.triggerBtn = document.createElement('button');
    this.triggerBtn.id = config.id;
    this.triggerBtn.type = 'button';
    this.triggerBtn.className = 'slate-dropdown-trigger';
    this.triggerBtn.setAttribute('aria-haspopup', 'listbox');
    this.triggerBtn.setAttribute('aria-expanded', 'false');
    this.triggerBtn.setAttribute('aria-label', config.ariaLabel);

    const leftCluster = document.createElement('span');
    leftCluster.className = 'slate-dropdown-trigger-left';

    this.triggerIconEl = makeIcon('tune', 'slate-dropdown-icon');
    this.triggerLabelEl = document.createElement('span');
    this.triggerLabelEl.className = 'slate-dropdown-label';
    leftCluster.append(this.triggerIconEl, this.triggerLabelEl);

    this.chevronEl = makeIcon('expand_more', 'slate-dropdown-chevron');
    this.triggerBtn.append(leftCluster, this.chevronEl);

    this.triggerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.isOpen) {
        this.close();
      } else {
        this.open();
      }
    });

    this.root.appendChild(this.triggerBtn);

    // Floating menu portal
    this.menuEl = document.createElement('div');
    this.menuEl.className = 'slate-dropdown-menu hidden';
    this.menuEl.setAttribute('role', 'listbox');
    this.menuEl.setAttribute('aria-label', config.ariaLabel);

    for (const opt of this.options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'slate-dropdown-option';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', 'false');

      const optLeft = document.createElement('span');
      optLeft.className = 'slate-dropdown-opt-left';

      if (opt.icon) {
        optLeft.appendChild(makeIcon(opt.icon, 'slate-dropdown-opt-icon'));
      }

      const textCol = document.createElement('span');
      textCol.className = 'slate-dropdown-opt-copy';
      const titleEl = document.createElement('span');
      titleEl.className = 'slate-dropdown-opt-title';
      titleEl.textContent = opt.label;
      textCol.appendChild(titleEl);

      if (opt.subtitle) {
        const subEl = document.createElement('span');
        subEl.className = 'slate-dropdown-opt-sub';
        subEl.textContent = opt.subtitle;
        textCol.appendChild(subEl);
      }

      optLeft.appendChild(textCol);

      const checkIcon = makeIcon('check', 'slate-dropdown-opt-check');
      btn.append(optLeft, checkIcon);

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.selectValue(opt.value, true);
        this.close();
      });

      this.optionEls.set(opt.value, btn);
      this.menuEl.appendChild(btn);
    }

    this.setValue(config.initialValue ?? '');
  }

  getValue(): string {
    return this.currentValue;
  }

  setValue(value: string): void {
    this.selectValue(value, false);
  }

  private selectValue(value: string, emit: boolean): void {
    const matched = this.options.find((o) => o.value === value);
    this.currentValue = matched ? matched.value : '';

    if (matched) {
      this.triggerLabelEl.textContent = matched.label;
      this.triggerLabelEl.classList.remove('is-placeholder');
      if (matched.icon) {
        this.triggerIconEl.textContent = matched.icon;
        this.triggerIconEl.classList.remove('hidden');
      } else {
        this.triggerIconEl.classList.add('hidden');
      }
    } else {
      this.triggerLabelEl.textContent = this.placeholder;
      this.triggerLabelEl.classList.add('is-placeholder');
      this.triggerIconEl.textContent = 'music_note';
      this.triggerIconEl.classList.remove('hidden');
    }

    for (const [val, el] of this.optionEls) {
      const selected = val === this.currentValue;
      el.classList.toggle('selected', selected);
      el.setAttribute('aria-selected', String(selected));
    }

    if (emit) {
      this.onChange(this.currentValue);
    }
  }

  open(): void {
    if (this.isOpen) return;
    if (activeOpenDropdown && activeOpenDropdown !== this) {
      activeOpenDropdown.close();
    }
    activeOpenDropdown = this;
    this.isOpen = true;
    this.root.classList.add('open');
    this.triggerBtn.setAttribute('aria-expanded', 'true');

    if (!this.menuEl.parentElement) {
      document.body.appendChild(this.menuEl);
    }
    this.menuEl.classList.remove('hidden');
    this.positionMenu();
    const selectedEl = this.optionEls.get(this.currentValue);
    selectedEl?.scrollIntoView({ block: 'nearest' });

    window.addEventListener('pointerdown', this.handleOutsidePointer, true);
    window.addEventListener('keydown', this.handleKeyDown, true);
    window.addEventListener('resize', this.handleViewportChange);
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    if (activeOpenDropdown === this) {
      activeOpenDropdown = null;
    }
    this.root.classList.remove('open');
    this.triggerBtn.setAttribute('aria-expanded', 'false');
    this.menuEl.classList.add('hidden');

    window.removeEventListener('pointerdown', this.handleOutsidePointer, true);
    window.removeEventListener('keydown', this.handleKeyDown, true);
    window.removeEventListener('resize', this.handleViewportChange);
  }

  private positionMenu(): void {
    const rect = this.triggerBtn.getBoundingClientRect();
    const gap = 6;
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;

    const width = Math.min(rect.width, viewportW - 16);
    const left = Math.max(8, Math.min(rect.left, viewportW - width - 8));

    this.menuEl.style.width = `${Math.round(width)}px`;
    this.menuEl.style.left = `${Math.round(left)}px`;
    this.menuEl.style.maxHeight = '';

    const maxCap = 340;
    const menuHeight = Math.min(this.menuEl.offsetHeight || 180, maxCap);
    const spaceBelow = viewportH - rect.bottom - gap - 8;
    const spaceAbove = rect.top - gap - 8;

    if (spaceBelow < menuHeight && spaceAbove > spaceBelow) {
      this.menuEl.style.top = '';
      this.menuEl.style.bottom = `${Math.round(viewportH - rect.top + gap)}px`;
      this.menuEl.style.maxHeight = `${Math.max(110, Math.min(maxCap, Math.round(spaceAbove)))}px`;
      this.menuEl.classList.add('flipped');
    } else {
      this.menuEl.style.bottom = '';
      this.menuEl.style.top = `${Math.round(rect.bottom + gap)}px`;
      this.menuEl.style.maxHeight = `${Math.max(110, Math.min(maxCap, Math.round(spaceBelow)))}px`;
      this.menuEl.classList.remove('flipped');
    }
  }
}

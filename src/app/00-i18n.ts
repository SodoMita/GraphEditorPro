// Система переводов для Graph Editor Pro
// Поддерживаемые языки: en, ru, de, fr, es, pt, it, zh, ja, ko (10 языков)
const I18N: I18nService = {
  // === Счётные существительные (склонение по числу) ===
  // Строки вида '{n:node}' подставляют число вместе с правильной формой слова:
  // en → 1 node / 3 nodes, ru → 1 узел / 3 узла / 5 узлов.
  nouns: {
    en: {
      node: ['node', 'nodes'],
      edge: ['edge', 'edges'],
      pass: ['pass', 'passes'],
      point: ['point', 'points'],
      value: ['value', 'values'],
      definition: ['definition', 'definitions'],
      attribute: ['attribute', 'attributes'],
    },
    ru: {
      node: ['узел', 'узла', 'узлов'],
      edge: ['ребро', 'ребра', 'рёбер'],
      pass: ['проход', 'прохода', 'проходов'],
      point: ['точка', 'точки', 'точек'],
      value: ['значение', 'значения', 'значений'],
      definition: ['определение', 'определения', 'определений'],
      attribute: ['атрибут', 'атрибута', 'атрибутов'],
    },
  },

  // === Статические тексты HTML (по data-i18n ключу) и динамические строки ===
  // Базовые переводы (en/ru) лежат в i18n-base.ts; остальные восемь языков
  // подключаются файлами i18n-<lang>.ts через I18N.registerLocale(...).
  strings: I18N_BASE_STRINGS,
  dynamic: I18N_BASE_DYNAMIC,

  // Текущий язык
  current: 'en',
  // Последний применённый doc_title и его предыдущая форма. Пока title равен
  // одной из них, это ещё плейсхолдер по умолчанию — при смене языка он
  // переводится по هذه отметке, а не по списку известных переводов (который
  // сломается, как только какой-нибудь язык переведёт «untitled»).
  lastDocTitle: 'untitled',
  prevDocTitle: 'untitled',
  // Все поддерживаемые языки в порядке переключения (en → ru → de → ...).
  languages: ['en', 'ru', 'de', 'fr', 'es', 'pt', 'it', 'zh', 'ja', 'ko'],
  // Самоназвания языков — для тоста «Язык: …» и выпадающего списка.
  langNames: {
    en: 'English', ru: 'Русский', de: 'Deutsch', fr: 'Français', es: 'Español',
    pt: 'Português', it: 'Italiano', zh: '简体中文', ja: '日本語', ko: '한국어',
  },
  // Какую форму счётного существительного брать для числа (см. plural()).
  pluralRules: {
    en: (n: number) => (n === 1 ? 0 : 1),
    ru: (n: number) => {
      const mod10 = n % 10, mod100 = n % 100;
      if (mod10 === 1 && mod100 !== 11) return 0;
      if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 1;
      return 2;
    },
  } as Record<string, (n: number) => number>,
  // Разделитель между числом и существительным (в CJK языках пустой).
  nounSep: { zh: '', ja: '', ko: '' } as Record<string, string>,

  // Форма счётного существительного для числа (ru: 1 узел, 2 узла, 5 узлов)
  plural(count, forms: readonly string[]): string {
    const n = Math.abs(Number(count) || 0);
    const rule = this.pluralRules[this.current] || this.pluralRules.en;
    const index = rule(n);
    return index >= 0 && index < forms.length ? forms[index] : forms[forms.length - 1];
  },

  // Получить перевод строки по ключу
  t(key, params = {}) {
    const entry = this.strings[key] || this.dynamic[key];
    if (!entry) return key;
    let s = entry[this.current] || entry.en || key;
    if (params) {
      // {n:node} → "{n} узел/узла/узлов" — число и склонённое слово вместе.
      s = s.replace(/\{(\w+):(\w+)\}/g, (_match, paramName, nounName) => {
        const forms = (this.nouns[this.current] || this.nouns.en)[nounName];
        const value = Number(params[paramName]);
        if (!forms || !Number.isFinite(value)) return String(params[paramName] ?? '');
        return `${value}${this.nounSep[this.current] ?? ' '}${this.plural(value, forms)}`;
      });
      for (const [k, v] of Object.entries(params)) {
        s = s.replace(new RegExp('\\{' + k + '\\}', 'g'), () => String(v));
      }
    }
    return s;
  },

  // Применить переводы ко всем элементам с data-i18n
  applyAll() {
    document.documentElement.lang = this.current;
    document.querySelectorAll<HTMLElement>('[data-i18n]').forEach(el => {
      const key = el.dataset.i18n;
      el.textContent = this.t(key);
    });
    document.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach(el => {
      const key = el.dataset.i18nTitle;
      el.setAttribute('title', this.t(key));
    });
    document.querySelectorAll<HTMLElement>('[data-i18n-aria-label]').forEach(el => {
      const key = el.dataset.i18nAriaLabel;
      el.setAttribute('aria-label', this.t(key));
    });
    document.querySelectorAll<HTMLElement>('[data-i18n-placeholder]').forEach(el => {
      const key = el.dataset.i18nPlaceholder;
      el.setAttribute('placeholder', this.t(key));
    });
    document.querySelectorAll<HTMLElement>('[data-i18n-value]').forEach(el => {
      const key = el.dataset.i18nValue;
      el.setAttribute('value', this.t(key));
    });
    // HTML translations (for elements with inline formatting like <b> tags)
    document.querySelectorAll<HTMLElement>('[data-i18n-html]').forEach(el => {
      const key = el.dataset.i18nHtml;
      el.innerHTML = this.t(key);
    });
    // Show the language the button will switch to without replacing its SVG.
    const langCode = document.getElementById('langCode');
    if (langCode){
      const currentIndex = this.languages.indexOf(this.current);
      const next = this.languages[(currentIndex + 1) % this.languages.length] || 'en';
      langCode.textContent = next.toUpperCase();
      // Accessible name must contain the visible label (the code shown), not
      // just the generic "Switch language" action.
      const langBtn = document.getElementById('btnLang');
      if (langBtn) langBtn.setAttribute('aria-label', this.t('lang_switch') + ': ' + langCode.textContent);
    }
    // Keep the language selector in sync with the current language.
    const langSelect = document.getElementById('langSelect') as HTMLSelectElement | null;
    if (langSelect && langSelect.value !== this.current) langSelect.value = this.current;
    // Обновить title документа: значение, равное прошлому doc_title, всё ещё
    // является плейсхолдером по умолчанию — подставляем перевод текущего языка.
    const titleInput = document.getElementById('docTitleInput') as HTMLInputElement | null;
    if (titleInput && titleInput.value === this.lastDocTitle) {
      titleInput.value = this.t('doc_title');
    }
    this.prevDocTitle = this.lastDocTitle;
    this.lastDocTitle = this.t('doc_title');
  },

  // Переключить язык (по кругу: en → ru → de → fr → es → pt → it → zh → ja → ko)
  toggle() {
    const index = this.languages.indexOf(this.current);
    const next = this.languages[(index + 1) % this.languages.length] || 'en';
    this.setLang(next);
  },

  // Установить язык по коду. false — код не поддерживается; true — язык
  // установлен (повторный вызов для текущего языка — no-op, а не ошибка).
  setLang(lang) {
    if (!this.languages.includes(lang)) return false;
    if (lang === this.current) return true;
    this.current = lang;
    try { localStorage.setItem('graph-editor-lang', lang); } catch {}
    this.applyAll();
    // Триггерим перерисовку для динамического контента
    window.dispatchEvent(new Event('i18n-change'));
    return true;
  },

  // Загрузить сохранённый язык
  load() {
    try {
      const saved = localStorage.getItem('graph-editor-lang');
      if (saved && this.languages.includes(saved)) this.current = saved;
    } catch {}
  },

  // Подключить дополнительный язык (вызывается из i18n-<lang>.ts до bootstrap).
  registerLocale(lang, locale) {
    if (!lang) return;
    if (!this.languages.includes(lang)) this.languages.push(lang);
    const attach = (dict: Record<string, Translation>, source: Record<string, string>) => {
      for (const key of Object.keys(source)) {
        const value = source[key];
        const entry = dict[key];
        if (entry) entry[lang] = value;
        else {
          // Ключа нет в i18n-base.ts: без предупреждения опечатка в имени
          // ключа молча превратилась бы в англо-русский fallback.
          console.warn(`i18n: key "${key}" from locale "${lang}" is missing from i18n-base.ts`);
          dict[key] = { en: value, ru: value };
        }
      }
    };
    attach(this.strings, locale.strings);
    attach(this.dynamic, locale.dynamic);
    if (locale.nouns) {
      this.nouns[lang] = locale.nouns;
      this.pluralRules[lang] = locale.pluralRule || ((n: number) => (n === 1 ? 0 : 1));
      this.nounSep[lang] = locale.nounSep ?? ' ';
    }
  },
};


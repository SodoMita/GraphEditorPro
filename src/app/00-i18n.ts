// Система переводов для Graph Editor Pro
// Поддерживаемые языки: en, ru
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

  // === Статические тексты HTML (по data-i18n ключу) ===
  strings: {
    // --- Topbar / toolbar ---
    'brand_name': { en: 'Graph Editor Pro', ru: 'Graph Editor Pro' },
    'doc_title': { en: 'untitled', ru: 'безымянный' },
    'view_graph': { en: 'Graph', ru: 'Граф' },
    'view_matrix': { en: 'Matrix', ru: 'Матрица' },
    'view_edges': { en: 'Edges', ru: 'Рёбра' },
    'view_graph_title': { en: 'Show/hide graph canvas', ru: 'Показать/скрыть холст' },
    'view_matrix_title': { en: 'Show/hide adjacency matrix', ru: 'Показать/скрыть матрицу смежности' },
    'view_edges_title': { en: 'Show/hide edge list', ru: 'Показать/скрыть список рёбер' },
    'view_keep_last': { en: 'At least one view must stay visible', ru: 'Хотя бы один вид должен оставаться видимым' },
    'orient_toggle': { en: 'Toggle split orientation (vertical/horizontal)', ru: 'Переключить ориентацию разделения (вертикально/горизонтально)' },
    'orient_to_h': { en: 'Switch to horizontal split (canvas left, panels right)', ru: 'Горизонтальное разделение (холст слева, панели справа)' },
    'orient_to_v': { en: 'Switch to vertical split (canvas on top, panels below)', ru: 'Вертикальное разделение (холст сверху, панели снизу)' },
    'presets_open': { en: 'Open style presets overlay', ru: 'Открыть пресеты стилей' },
    'undo': { en: 'Undo', ru: 'Отменить' },
    'redo': { en: 'Redo', ru: 'Повторить' },
    'sample': { en: 'Sample', ru: 'Пример' },
    'delete': { en: 'Delete', ru: 'Удалить' },
    'clear': { en: 'Clear', ru: 'Очистить' },
    'lang_switch': { en: 'Switch language', ru: 'Сменить язык' },
    'delete_selected': { en: 'Delete selected', ru: 'Удалить выбранное' },
    'clear_graph': { en: 'Clear graph', ru: 'Очистить граф' },
    'add_sample': { en: 'Add sample graph', ru: 'Добавить пример графа' },

    // --- Tabs ---
    'tab_edit': { en: 'Edit', ru: 'Правка' },
    'tab_style': { en: 'Style', ru: 'Стиль' },
    'tab_algo': { en: 'Algo', ru: 'Алгоритмы' },
    'tab_data': { en: 'Data', ru: 'Данные' },
    'tab_perf': { en: 'Performance', ru: 'Производительность' },
    'tab_help': { en: 'Help', ru: 'Справка' },

    // --- Navigation ---
    'menu_open': { en: 'Open tools and properties', ru: 'Открыть инструменты и свойства' },
    'panel_close': { en: 'Close panels', ru: 'Закрыть панели' },
    'tools_panel': { en: 'Tools and properties', ru: 'Инструменты и свойства' },
    'behavior_grid': { en: 'Behavior & grid', ru: 'Поведение и сетка' },
    'rendering_backend': { en: 'Rendering backend', ru: 'Движок отрисовки' },
    'rendering_backend_sub': { en: '(graph, matrix, edge list)', ru: '(граф, матрица, список рёбер)' },
    'render_backend_label': { en: 'Renderer', ru: 'Отрисовщик' },
    'render_backend_svg': { en: 'SVG / DOM (default)', ru: 'SVG / DOM (по умолчанию)' },
    'render_backend_webgl': { en: 'WebGL / Canvas (experimental)', ru: 'WebGL / Canvas (экспериментальный)' },
    'render_backend_note': { en: 'WebGL/Canvas rendering is opt-in. If WebGL is unavailable or fails, the editor falls back to the standard SVG/DOM renderer.', ru: 'Отрисовка WebGL/Canvas включается вручную. Если WebGL недоступен или произойдёт ошибка, редактор вернётся к стандартному SVG/DOM-отрисовщику.' },
    'render_backend_unavailable': { en: 'WebGL is not available in this browser. Using the SVG/DOM renderer.', ru: 'WebGL недоступен в этом браузере. Используется SVG/DOM-отрисовщик.' },
    'render_backend_context_lost': { en: 'WebGL context was lost. Falling back to the SVG/DOM renderer.', ru: 'Контекст WebGL потерян. Возврат к SVG/DOM-отрисовщику.' },
    'render_backend_restored': { en: 'WebGL context restored. Rendering resumed.', ru: 'Контекст WebGL восстановлен. Отрисовка возобновлена.' },
    'render_backend_error': { en: 'WebGL renderer error. Falling back to the SVG/DOM renderer.', ru: 'Ошибка WebGL-отрисовщика. Возврат к SVG/DOM-отрисовщику.' },
    'render_backend_active_webgl': { en: 'WebGL/Canvas rendering enabled for graph, matrix, and edge list.', ru: 'Включена отрисовка WebGL/Canvas для графа, матрицы и списка рёбер.' },
    'render_backend_active_svg': { en: 'Standard SVG/DOM rendering enabled.', ru: 'Включена стандартная отрисовка SVG/DOM.' },
    // --- Groups / landmarks (aria-labels, подписи областей) ---
    'group_doc_name': { en: 'Document name', ru: 'Имя документа' },
    'group_doc_commands': { en: 'Document commands', ru: 'Команды документа' },
    'group_view_switcher': { en: 'View switcher', ru: 'Переключение видов' },
    'group_tool_panels': { en: 'Tool panels', ru: 'Панели инструментов' },
    'group_zoom_controls': { en: 'Zoom controls', ru: 'Управление масштабом' },
    'group_edit_modes': { en: 'Edit modes', ru: 'Режимы редактирования' },
    'group_edge_tools': { en: 'Edge tools', ru: 'Инструменты рёбер' },
    'group_selection_tools': { en: 'Selection tools', ru: 'Инструменты выделения' },

    // --- Algo tab: buttons ---
    'algo_components': { en: 'Components', ru: 'Компоненты' },
    'algo_topological': { en: 'Topological', ru: 'Топология' },
    'algo_stats': { en: 'Stats', ru: 'Статистика' },
    'algo_bfs_title': { en: 'Breadth-first search order from the start node', ru: 'Обход в ширину (BFS) от стартового узла' },
    'algo_dfs_title': { en: 'Depth-first search order from the start node', ru: 'Обход в глубину (DFS) от стартового узла' },
    'algo_dijkstra_title': { en: 'Shortest-path distances from the start node', ru: 'Кратчайшие расстояния от стартового узла (Дейкстра)' },

    // --- Style tab: weight-range field labels ---
    'weight_min': { en: 'Weight min', ru: 'Мин. вес' },
    'weight_max': { en: 'Weight max', ru: 'Макс. вес' },

    // --- Edit tab: Mode ---
    'mode_title': { en: 'Mode', ru: 'Режим' },
    'mode_select': { en: 'Select', ru: 'Выбор' },
    'mode_move': { en: 'Move', ru: 'Перемещение' },
    'mode_node': { en: 'Node', ru: 'Узел' },
    'mode_edge': { en: 'Edge', ru: 'Ребро' },
    'mode_select_title': { en: 'Select and move nodes', ru: 'Выбирать и перемещать узлы' },
    'mode_move_title': { en: 'Pan the canvas by dragging', ru: 'Панорамировать холст перетаскиванием' },
    'mode_node_title': { en: 'Click canvas to add nodes', ru: 'Клик по холсту добавляет узлы' },
    'mode_edge_title': { en: 'Drag from a node to another node or empty canvas', ru: 'Перетащить от узла к другому узлу или на пустой холст' },
    'flip_selected_edges': { en: 'Flip selected directed edges', ru: 'Развернуть выбранные направленные рёбра' },
    'mode_tip': { en: 'Tip: use Move mode or hold Space to pan. Pinch the canvas to zoom/pan on touch screens.', ru: 'Подсказка: панорамируйте в режиме «Перемещение» или удерживая Пробел. На сенсорных экранах масштабируйте щипком.' },

    // --- Edit tab: Selection ---
    'canvas_selection': { en: 'Canvas selection', ru: 'Выделение на холсте' },
    'sel_single': { en: 'Single', ru: 'Одиночное выделение' },
    'sel_rect': { en: 'Rect', ru: 'Прямоугольник' },
    'sel_brush': { en: 'Brush', ru: 'Кисть' },
    'sel_lasso': { en: 'Lasso', ru: 'Лассо' },
    'sel_line': { en: 'Line', ru: 'Линия' },
    'sel_polygon': { en: 'Polygon', ru: 'Многоугольник' },
    'sel_adjacent': { en: 'Adjacent', ru: 'Смежные' },
    'sel_directed_adj': { en: 'Directed adjacent', ru: 'Смежные по направлению' },
    'sel_result': { en: 'Selection result', ru: 'Результат выделения' },
    'sel_override': { en: 'Override', ru: 'Замена' },
    'sel_add': { en: 'Add', ru: 'Добавить' },
    'sel_subtract': { en: 'Subtract', ru: 'Вычесть' },
    'sel_override_title': { en: 'Replace current selection', ru: 'Заменить текущее выделение' },
    'sel_add_title': { en: 'Add to current selection', ru: 'Добавить к текущему выделению' },
    'sel_subtract_title': { en: 'Remove from current selection', ru: 'Вычесть из текущего выделения' },
    'brush_diameter': { en: 'Brush diameter', ru: 'Диаметр кисти' },
    'hit_test': { en: 'Selection hit target', ru: 'Зона срабатывания' },
    'hit_any': { en: 'Any part', ru: 'Любая часть' },
    'hit_center': { en: 'Centres', ru: 'Центры' },
    'hit_any_title': { en: 'Select nodes or edges by any part', ru: 'Выбирать узлы и рёбра по любой части' },
    'hit_center_title': { en: 'Select only at exact centres', ru: 'Выбирать только по точным центрам' },
    'sel_tip': { en: 'Selection tools work in Select mode. Use Override/Add/Subtract; Shift temporarily adds to the current selection. Polygon uses clicks; click the first point or double-click to close.', ru: 'Инструменты выделения работают в режиме «Выбор». Режим «Результат выделения» задаёт, что делать с текущим выделением: заменить, добавить или вычесть; Shift временно добавляет к выделению. Многоугольник строится кликами — замкните его кликом по первой точке или двойным кликом.' },
    // --- Selection transform gizmo ---
    'gizmo_tools': { en: 'Transform gizmo tools', ru: 'Инструменты гизмо трансформации' },
    'gizmo_move': { en: 'Translate selected nodes: drag the arrows or the centre', ru: 'Перемещение выбранных узлов: тяните стрелки или центр' },
    'gizmo_rotate': { en: 'Rotate selected nodes around the pivot (Shift = 15° steps)', ru: 'Вращение выбранных узлов вокруг точки опоры (Shift = шаг 15°)' },
    'gizmo_scale': { en: 'Scale selected node positions from the pivot (node sizes unchanged)', ru: 'Масштаб позиций выбранных узлов от точки опоры (размеры узлов не меняются)' },
    'gizmo_rect': { en: 'Rect: stretch selected node positions with the bounding box (Alt = from centre, Shift = keep aspect)', ru: 'Прямоугольник: растягивать позиции выбранных узлов рамкой (Alt = от центра, Shift = сохранять пропорции)' },
    'gizmo_enabled': { en: 'Show transform gizmo for the selection (translate / rotate / scale / rect — positions only)', ru: 'Показывать гизмо трансформации выделения (перемещение / вращение / масштаб / рамка — только позиции)' },
    'gizmo_pivot': { en: 'Pivot — drag to move the rotation/scale centre, double-click to reset', ru: 'Точка опоры — перетащите, чтобы сместить центр вращения/масштаба, двойной клик — сброс' },
    'gizmo_section': { en: 'Transform gizmo', ru: 'Гизмо трансформации' },
    'gizmo_section_sub': { en: '(positions only)', ru: '(только позиции)' },
    'gizmo_move_label': { en: 'Move', ru: 'Перемещение' },
    'gizmo_rotate_label': { en: 'Rotate', ru: 'Вращение' },
    'gizmo_scale_label': { en: 'Scale', ru: 'Масштаб' },
    'gizmo_rect_label': { en: 'Rect', ru: 'Рамка' },
    'gizmo_note': { en: 'Drag the on-canvas handles to transform the selected nodes (or a selected edge’s endpoints). Only positions change; sizes, shapes, labels, colours and edge styles stay untouched.', ru: 'Перетаскивайте маркеры на холсте, чтобы преобразовать выбранные узлы (или концы выбранного ребра). Меняются только позиции; размеры, формы, подписи, цвета и стили рёбер не затрагиваются.' },
    'gizmo_keys': { en: 'Keys 1–4 choose a tool; G shows/hides the gizmo. Drag the white pivot in Rotate/Scale/Rect to move the transform centre (double-click resets). Shift snaps rotation and locks proportions; Alt rect-stretches from the centre; Esc cancels; arrows nudge.', ru: 'Клавиши 1–4 выбирают инструмент; G показывает/скрывает гизмо. Белую точку опоры в Вращении/Масштабе/Рамке можно перетаскивать (двойной клик — сброс). Shift — шаг поворота и пропорции; Alt — рамка от центра; Esc — отмена; стрелки сдвигают выделение.' },
    'gizmo_active': { en: 'Active: {mode} · {n:node} · positions only', ru: 'Активно: {mode} · затронуто {n:node} · только позиции' },
    'gizmo_no_selection': { en: 'Select nodes (or an edge) in Select mode to transform their positions.', ru: 'Выделите узлы (или ребро) в режиме Выбора, чтобы изменить их позиции.' },
    'gizmo_hidden': { en: 'Gizmo hidden — press G or enable “Show transform gizmo”.', ru: 'Гизмо скрыто — нажмите G или включите «Показывать гизмо трансформации».' },

    // --- Edit tab: Node placement ---
    'node_placement': { en: 'Node placement', ru: 'Размещение узлов' },
    'node_placement_sub': { en: '(values for newly added nodes)', ru: '(значения для новых узлов)' },
    'shape': { en: 'Shape', ru: 'Форма' },
    'color': { en: 'Color', ru: 'Цвет' },
    'width': { en: 'Width', ru: 'Ширина' },
    'height': { en: 'Height', ru: 'Высота' },
    'stroke_color': { en: 'Stroke color', ru: 'Цвет обводки' },
    'stroke_size': { en: 'Stroke size', ru: 'Толщина обводки' },
    'stroke_style': { en: 'Stroke style', ru: 'Стиль обводки' },
    'arrow_size': { en: 'Arrow size', ru: 'Размер стрелки' },
    'type': { en: 'Type', ru: 'Тип' },
    'label_prefix': { en: 'Label prefix / exact label', ru: 'Префикс метки / точная метка' },
    'label_color': { en: 'Label color', ru: 'Цвет метки' },
    'label_font': { en: 'Label font', ru: 'Шрифт метки' },
    'session_fonts': { en: 'Session fonts', ru: 'Шрифты сеанса' },
    'session_fonts_note': { en: 'Browsers hide system-font inventories for privacy. Where supported, scan to request access and see exact family names; otherwise, type a name or upload a local font for this session. Fonts are never uploaded or saved with the graph.', ru: 'Браузеры скрывают список системных шрифтов ради конфиденциальности. В поддерживаемых браузерах нажмите кнопку, чтобы запросить доступ и увидеть точные названия семейств; иначе введите название вручную или загрузите локальный файл на время сеанса. Шрифты не отправляются и не сохраняются в графе.' },
    'system_fonts': { en: 'Detected system and session fonts', ru: 'Найденные системные шрифты и шрифты сеанса' },
    'scan_system_fonts': { en: 'Detect installed fonts', ru: 'Найти установленные шрифты' },
    'system_fonts_scanning': { en: 'Requesting access to installed fonts…', ru: 'Запрашиваем доступ к установленным шрифтам…' },
    'system_fonts_count': { en: 'Found {count} font families. Names stay on this device.', ru: 'Найдено семейств шрифтов: {count}. Названия остаются на этом устройстве.' },
    'system_fonts_none': { en: 'No installed font families were returned by the browser.', ru: 'Браузер не вернул названия установленных семейств шрифтов.' },
    'system_fonts_unsupported': { en: 'This browser does not offer system-font listing. Try a Chromium-based browser, type a family name, or upload a font file.', ru: 'Этот браузер не предоставляет список системных шрифтов. Используйте браузер на Chromium, введите название семейства или загрузите файл шрифта.' },
    'system_fonts_denied': { en: 'Font access was blocked or denied. Allow local-font access in the browser and try again.', ru: 'Доступ к шрифтам заблокирован или запрещён. Разрешите доступ к локальным шрифтам в браузере и повторите попытку.' },
    'system_font_sample': { en: 'Aa 0123 Ж漢😀', ru: 'Aa 0123 Ж漢😀' },
    'session_font_family': { en: 'Family name (optional)', ru: 'Название семейства (необязательно)' },
    'session_font_file': { en: 'Font file', ru: 'Файл шрифта' },
    'session_font_nearest': { en: 'Use nearest-neighbor sampling (pixel font)', ru: 'Использовать выборку ближайшего соседа (пиксельный шрифт)' },
    'session_font_remove': { en: 'Remove', ru: 'Удалить' },
    'session_font_ready': { en: '{family} is ready for labels.', ru: '{family} готов к использованию в метках.' },
    'session_font_error': { en: 'This font could not be loaded in this browser.', ru: 'Не удалось загрузить этот шрифт в браузере.' },
    'label_size': { en: 'Label size', ru: 'Размер метки' },
    'label_pos': { en: 'Label position', ru: 'Положение метки' },
    'inherit_defaults': { en: 'New nodes inherit Style-tab defaults (unset visual properties)', ru: 'Новые узлы наследуют значения вкладки «Стиль» (визуальные свойства не заданы)' },
    'inherit_defaults_desc': { en: 'When on, new nodes have unset visual properties and follow Style-tab defaults dynamically. Turn off to bake the values above into each new node.', ru: 'Когда включено, новые узлы не имеют собственных визуальных свойств и следуют значениям вкладки «Стиль». Выключите, чтобы закрепить значения выше за каждым новым узлом.' },
    'no_label': { en: 'Create nodes with no label (empty label — no text shown on canvas)', ru: 'Создавать узлы без метки (пустая метка — текст на холсте не отображается)' },
    'snap_grid': { en: 'Snap nodes to grid', ru: 'Привязка узлов к сетке' },
    'snap_x': { en: 'Snap X to other nodes', ru: 'Привязка X к другим узлам' },
    'snap_y': { en: 'Snap Y to other nodes', ru: 'Привязка Y к другим узлам' },
    'grid_width': { en: 'Grid width', ru: 'Ширина сетки' },
    'grid_height': { en: 'Grid height', ru: 'Высота сетки' },
    'grid_desc': { en: 'The visual grid uses these dimensions, and grid snap follows them.', ru: 'Визуальная сетка использует эти размеры, привязка к сетке следует им.' },

    // --- Shapes ---
    'shape_circle': { en: 'Circle', ru: 'Круг' },
    'shape_square': { en: 'Square', ru: 'Квадрат' },
    'shape_diamond': { en: 'Diamond', ru: 'Ромб' },
    'shape_triangleUp': { en: 'Triangle up', ru: 'Треугольник вверх' },
    'shape_triangleDown': { en: 'Triangle down', ru: 'Треугольник вниз' },
    'shape_hexagon': { en: 'Hexagon', ru: 'Шестиугольник' },

    // --- Stroke styles --- (QVGE-compatible: CUtils::penStyleToText)
    'stroke_solid': { en: 'Solid', ru: 'Сплошная' },
    'stroke_dashed': { en: 'Dashed', ru: 'Штриховая' },
    'stroke_dotted': { en: 'Dotted', ru: 'Пунктирная' },
    'stroke_dashdot': { en: 'Dash-dot', ru: 'Штрих-пунктирная' },
    'stroke_dashdotdot': { en: 'Dash-dot-dot', ru: 'Штрих-два пунктира' },
    'stroke_none': { en: 'None', ru: 'Без обводки' },
    'stroke_inherit': { en: 'Inherit', ru: 'Наследовать' },

    // --- Label positions ---
    'pos_center': { en: 'Center', ru: 'Центр' },
    'pos_top': { en: 'Top', ru: 'Сверху' },
    'pos_bottom': { en: 'Bottom', ru: 'Снизу' },
    'pos_left': { en: 'Left', ru: 'Слева' },
    'pos_right': { en: 'Right', ru: 'Справа' },

    // --- Edit tab: Edge defaults ---
    'edge_defaults': { en: 'New edge defaults', ru: 'Новые рёбра по умолчанию' },
    'weight': { en: 'Weight', ru: 'Вес' },
    'label': { en: 'Label', ru: 'Метка' },
    'directed_edge': { en: 'Directed edge', ru: 'Направленное ребро' },
    'none_placeholder': { en: 'none', ru: 'нет' },
    'auto_label_placeholder': { en: 'Auto: A, B, C…', ru: 'Авто: A, B, C…' },
    'optional_placeholder': { en: 'Optional', ru: 'Необязательно' },
    'end_placeholder': { en: 'end', ru: 'конец' },

    // --- Edit tab: Selection panel ---
    'selection': { en: 'Selection', ru: 'Выделение' },
    'nothing_selected': { en: 'Nothing selected.', ru: 'Ничего не выбрано.' },
    'adjacent': { en: 'Adjacent', ru: 'Смежные' },
    'directed_adj_short': { en: 'Directed adj.', ru: 'Смежные по выходу' },
    'clear_sel': { en: 'Clear', ru: 'Очистить' },
    'delete_sel': { en: 'Delete', ru: 'Удалить' },
    'applies_to_all': { en: 'applies to all', ru: 'применить ко всем' },
    'style_blank_inherit': { en: 'Style', ru: 'Стиль' },
    'blank_inherit': { en: '(blank = inherit)', ru: '(пусто = наследовать)' },
    'reset_style': { en: 'Reset style', ru: 'Сбросить стиль' },
    'delete_edge': { en: 'Delete edge', ru: 'Удалить ребро' },
    'drag_hint': { en: 'Drag the ⇆ handle next to a number to scrub the value (Shift = fine).', ru: 'Перетаскивайте рукоятку ⇆ рядом с числом для изменения значения (Shift = точно).' },
    'order': { en: 'Order', ru: 'Порядок' },
    'keep': { en: '(keep)', ru: '(сохранить)' },
    'directed': { en: 'Directed', ru: 'Направленное' },
    'direction': { en: 'Direction', ru: 'Направление' },
    'directed_edge_short': { en: 'Directed', ru: 'Направленное' },
    'mutual_edge_short': { en: 'Mutual', ru: 'Взаимное' },
    'mutual': { en: 'mutual', ru: 'взаимных' },
    'undirected_edge_short': { en: 'Undirected', ru: 'Ненаправленное' },
    'reset_style_title': { en: 'Clear all per-item style overrides', ru: 'Очистить все переопределения стиля элемента' },
    'reset_edge_style_title': { en: 'Clear all per-edge style overrides', ru: 'Очистить все переопределения стиля ребра' },
    'x_coord': { en: 'X', ru: 'X' },
    'y_coord': { en: 'Y', ru: 'Y' },
    'id_label': { en: 'ID', ru: 'ID' },

    // --- Style tab ---
    'graph_defaults': { en: 'Graph defaults', ru: 'Граф по умолчанию' },
    'labels_policy': { en: 'Labels policy', ru: 'Отображение меток' },
    'label_outline': { en: 'Label outline', ru: 'Контур меток' },
    'label_outline_mode_outline': { en: 'Outline', ru: 'Контур' },
    'label_outline_mode_plate': { en: 'Background plate', ru: 'Подложка' },
    'label_outline_mode_none': { en: 'None', ru: 'Без контура' },
    'label_occlusion_culling': { en: 'Cull offscreen text glyphs', ru: 'Не отображать символы за границами экрана' },
    'label_outline_color': { en: 'Outline color', ru: 'Цвет контура' },
    'label_outline_width': { en: 'Outline width', ru: 'Толщина контура' },
    'labels_auto': { en: 'Auto (hide when many nodes)', ru: 'Авто (скрывать, если узлов много)' },
    'labels_on': { en: 'On (always show)', ru: 'Вкл (всегда показывать)' },
    'labels_off': { en: 'Off (never show)', ru: 'Выкл (никогда не показывать)' },
    'labels_policy_desc': { en: 'Auto hides labels when more than 30 nodes exist. Imported QVGE graphs with no labels stay unlabeled.', ru: 'В режиме «Авто» метки скрываются, если узлов больше 30. Импортированные графы QVGE без подписей остаются без подписей.' },
    'edge_weight_viz': { en: 'Edge weight visualization', ru: 'Визуализация веса рёбер' },
    'ew_number': { en: 'Show weight as number', ru: 'Показывать вес как число' },
    'ew_color': { en: 'Color gradient by weight', ru: 'Цветовой градиент по весу' },
    'ew_width': { en: 'Edge width by weight', ru: 'Толщина ребра по весу' },
    'ew_none': { en: 'No weight visualization', ru: 'Без визуализации веса' },
    'weight_range_min': { en: 'Weight range min', ru: 'Мин. вес' },
    'weight_range_max': { en: 'Weight range max', ru: 'Макс. вес' },
    'invert_note': { en: 'Min > max is valid — inverts the mapping (lower values give higher width/color).', ru: 'Мин. больше макс. — это допустимо: отображение инвертируется, и меньшие значения дают большую толщину и более яркий цвет.' },
    'corr_func': { en: 'Correlation function', ru: 'Функция корреляции' },
    'corr_linear': { en: 'Linear', ru: 'Линейная' },
    'corr_log': { en: 'Logarithmic', ru: 'Логарифмическая' },
    'corr_exp': { en: 'Exponential', ru: 'Экспоненциальная' },
    'corr_sqrt': { en: 'Square root', ru: 'Квадратный корень' },
    'edge_width_min': { en: 'Edge width min', ru: 'Мин. толщина' },
    'edge_width_max': { en: 'Edge width max', ru: 'Макс. толщина' },
    'gradient_low': { en: 'Gradient low color', ru: 'Цвет градиента (низ)' },
    'gradient_high': { en: 'Gradient high color', ru: 'Цвет градиента (верх)' },
    'range_clamp_note': { en: 'In color/width mode, weights outside the range are clamped; the number is shown as text fallback.', ru: 'В режимах «Цвет» и «Толщина» веса вне диапазона ограничиваются его границами; число показывается как текст.' },
    'canvas_bg': { en: 'Canvas background', ru: 'Фон холста' },
    'grid_minor_color': { en: 'Grid minor color', ru: 'Цвет мелкой сетки' },
    'grid_minor_alpha': { en: 'Grid minor alpha', ru: 'Прозрачность мелкой сетки' },
    'grid_major_color': { en: 'Grid major color', ru: 'Цвет крупной сетки' },
    'grid_major_alpha': { en: 'Grid major alpha', ru: 'Прозрачность крупной сетки' },

    'node_defaults': { en: 'Node defaults', ru: 'Узлы по умолчанию' },
    'edge_defaults_style': { en: 'Edge defaults', ru: 'Рёбра по умолчанию' },
    'apply_to_all_nodes': { en: 'Apply defaults to all nodes', ru: 'Применить ко всем узлам' },
    'apply_to_sel_nodes': { en: 'Apply defaults to selected', ru: 'Применить к выделению' },
    'apply_to_all_edges': { en: 'Apply defaults to all edges', ru: 'Применить ко всем рёбрам' },
    'apply_to_sel_edges': { en: 'Apply defaults to selected', ru: 'Применить к выделению' },
    'node_defaults_applied_sel': { en: 'Node defaults applied to {count:node}', ru: 'Значения по умолчанию применены: {count:node}' },
    'edge_defaults_applied_sel': { en: 'Edge defaults applied to {count:edge}', ru: 'Значения по умолчанию применены: {count:edge}' },
    'no_nodes_selected': { en: 'No nodes selected', ru: 'Нет выбранных узлов' },
    'no_edges_selected': { en: 'No edges selected', ru: 'Нет выбранных рёбер' },
    'type_styles_sub': { en: '(per-type overrides)', ru: '(переопределения по типу)' },
    'type_styles_desc': { en: 'Type a name, set style, then Save. Nodes with this type (and no per-node override) will use these visuals. Use "Clear per-node" to force type style to take effect.', ru: 'Введите имя, задайте стиль, затем Сохранить. Узлы этого типа (без своих переопределений) будут использовать этот вид. Используйте "Сбросить стиль узлов", чтобы применить стиль типа.' },
    'type_styles_desc_edge': { en: 'Type a name, set style, then Save. Edges with this type (and no per-edge override) will use these visuals.', ru: 'Введите имя, задайте стиль, затем Сохранить. Рёбра этого типа (без своих переопределений) будут использовать этот вид.' },
    'enter_type_name': { en: 'Type', ru: 'Тип' },
    'enter_type_placeholder': { en: 'enter type name', ru: 'введите имя типа' },
    'save': { en: 'Save', ru: 'Сохранить' },
    'delete_btn': { en: 'Delete', ru: 'Удалить' },
    'clear_per_node': { en: 'Clear per-node', ru: 'Сбросить стиль узлов' },
    'clear_per_node_title': { en: 'Clear per-node color/shape overrides so type style takes effect', ru: 'Сбросить переопределения цвета и формы узлов, чтобы применился стиль типа' },
    'clear_per_edge': { en: 'Clear per-edge', ru: 'Сбросить стиль рёбер' },
    'clear_per_edge_title': { en: 'Clear per-edge color overrides so type style takes effect', ru: 'Сбросить переопределения цвета рёбер, чтобы применился стиль типа' },
    'node_type_styles': { en: 'Node type styles', ru: 'Стили типов узлов' },
    'edge_type_styles': { en: 'Edge type styles', ru: 'Стили типов рёбер' },

    // --- Algo tab ---
    'run_algorithms': { en: 'Run algorithms', ru: 'Запуск алгоритмов' },
    'start_node': { en: 'Start node', ru: 'Стартовый узел' },
    'no_nodes': { en: 'No nodes', ru: 'Нет узлов' },
    'results': { en: 'Results', ru: 'Результаты' },
    'copy': { en: 'Copy', ru: 'Копировать' },
    'algo_output_init': { en: 'Create a graph, choose a start node, then run an algorithm.', ru: 'Создайте граф, выберите стартовый узел, затем запустите алгоритм.' },

    // --- Data tab ---
    'custom_attributes': { en: 'Custom attributes', ru: 'Пользовательские атрибуты' },
    'custom_attributes_help': { en: 'Define GraphML attributes for the graph, nodes, edges, or all of them.', ru: 'Определите атрибуты GraphML для графа, узлов, рёбер или всех сразу.' },
    'attribute_id': { en: 'Attribute ID (required)', ru: 'ID атрибута (обязательно)' },
    'attribute_scope': { en: 'Applies to', ru: 'Объект' },
    'attribute_type': { en: 'Type', ru: 'Тип' },
    'scope_graph': { en: 'Graph', ru: 'Граф' },
    'scope_node': { en: 'Node', ru: 'Узел' },
    'scope_edge': { en: 'Edge', ru: 'Ребро' },
    'scope_all': { en: 'All (graph, node, edge)', ru: 'Все (граф, узлы, рёбра)' },
    'add_attribute': { en: 'Add attribute', ru: 'Добавить атрибут' },
    'save_attribute': { en: 'Save', ru: 'Сохранить' },
    'attribute_id_empty': { en: 'Attribute ID cannot be empty.', ru: 'ID атрибута не может быть пустым.' },
    'attribute_id_duplicate': { en: 'An attribute with this ID already exists.', ru: 'Атрибут с таким ID уже существует.' },
    'attribute_added': { en: 'Custom attribute added', ru: 'Пользовательский атрибут добавлен' },
    'attribute_limit_reached': { en: 'Custom attribute limit (2000) reached. Delete one before adding another.', ru: 'Достигнут предел пользовательских атрибутов (2000). Удалите один перед добавлением нового.' },
    'attribute_import_skipped': { en: 'Skipped {n:definition} beyond the 2000 limit.', ru: 'Пропущено: {n:definition} сверх лимита 2000.' },
    'attribute_scope_values': { en: 'This attribute has {n:value} stored; values that cannot move with a scope change will be discarded. Continue?', ru: 'У этого атрибута сохранено {n:value}. При смене области значения будут удалены. Продолжить?' },
    'attribute_scope_renamed': { en: 'Pasted {n:attribute} renamed: the id is taken by a definition of another scope.', ru: 'Переименовано: {n:attribute} (id занят определением в другой области видимости).' },
    'attribute_updated': { en: 'Custom attribute updated', ru: 'Пользовательский атрибут изменён' },
    'custom_properties': { en: 'Custom properties', ru: 'Пользовательские свойства' },
    'custom_prop_unset': { en: '(unset)', ru: '(не задано)' },
    'custom_prop_title': { en: 'Custom property. An empty field clears the value.', ru: 'Пользовательское свойство. Пустое поле удаляет значение.' },
    'custom_prop_none': { en: 'No custom properties. Define them in the Data tab (Custom attributes).', ru: 'Пользовательских свойств нет. Задайте их на вкладке «Данные» (Пользовательские атрибуты).' },
    'custom_props_new_nodes': { en: '(applied to new nodes)', ru: '(применяются к новым узлам)' },
    'custom_props_new_edges': { en: '(applied to new edges)', ru: '(применяются к новым рёбрам)' },
    'custom_props_pager_label': { en: 'Custom properties pages', ru: 'Страницы пользовательских свойств' },
    'custom_props_prev_page': { en: '‹ Prev', ru: '‹ Назад' },
    'custom_props_next_page': { en: 'Next ›', ru: 'Вперёд ›' },
    'custom_props_page_status': { en: 'Showing {from}–{to} of {n}', ru: 'Показаны {from}–{to} из {n}' },
    'graph_values': { en: 'Graph values', ru: 'Значения графа' },
    'graph_values_help': { en: 'Values of graph-scope attributes. They apply to the whole document.', ru: 'Значения атрибутов, заданных для графа. Действуют на весь документ.' },
    'graph_values_none': { en: 'No graph-scope attributes defined yet. Add one above with scope “Graph”.', ru: 'Атрибуты для графа ещё не заданы. Добавьте их выше с областью «Граф».' },
    'attribute_invalid_number': { en: 'That value is not a valid number.', ru: 'Это значение не является корректным числом.' },
    'attribute_type_changed': { en: 'Type changed; removed {n:value} that cannot be represented as the new type.', ru: 'Тип изменён; удалено несовместимых значений: {n}.' },
    'attribute_deleted': { en: 'Custom attribute deleted', ru: 'Пользовательский атрибут удалён' },
    'import_export': { en: 'Import / export', ru: 'Импорт / экспорт' },
    'dot_import_units': { en: 'DOT import units', ru: 'Единицы импорта DOT' },
    'dot_export_units': { en: 'DOT export units', ru: 'Единицы экспорта DOT' },
    'dot_units_auto': { en: 'Auto (GraphViz signals)', ru: 'Авто (признаки GraphViz)' },
    'dot_units_inches': { en: 'Read as inches (QVGE)', ru: 'Читать как дюймы (QVGE)' },
    'dot_units_pixels': { en: 'Read as pixels (old GEP)', ru: 'Читать как пиксели (старый GEP)' },
    'dot_export_inches': { en: 'Inches (QVGE-compatible)', ru: 'Дюймы (совместимо с QVGE)' },
    'dot_export_points': { en: 'Points + inputscale=72 (neato -n)', ru: 'Пункты + inputscale=72 (neato -n)' },
    'append_mode': { en: 'Append to current graph (keep existing nodes/edges, styles, and background)', ru: 'Добавить к текущему графу (сохранить существующие узлы, рёбра, стили и фон)' },
    'export_json': { en: 'Export JSON', ru: 'Экспорт JSON' },
    'copy_json': { en: 'Copy JSON', ru: 'Копировать JSON' },
    'paste_json': { en: 'Paste JSON', ru: 'Вставить JSON' },
    'import_json': { en: 'Import JSON', ru: 'Импорт JSON' },
    'export_dot': { en: 'Export DOT', ru: 'Экспорт DOT' },
    'copy_dot': { en: 'Copy DOT', ru: 'Копировать DOT' },
    'paste_dot': { en: 'Paste DOT', ru: 'Вставить DOT' },
    'import_dot': { en: 'Import DOT', ru: 'Импорт DOT' },
    'graphml': { en: 'GraphML', ru: 'GraphML' },
    'export_graphml': { en: 'Export GraphML', ru: 'Экспорт GraphML' },
    'copy_graphml': { en: 'Copy GraphML', ru: 'Копировать GraphML' },
    'paste_graphml': { en: 'Paste GraphML', ru: 'Вставить GraphML' },
    'import_graphml': { en: 'Import GraphML', ru: 'Импорт GraphML' },
    'edges_csv': { en: 'Edges CSV', ru: 'Рёбра CSV' },
    'export_edges_csv': { en: 'Export Edges CSV', ru: 'Экспорт рёбер CSV' },
    'import_edges_csv': { en: 'Import Edges CSV', ru: 'Импорт рёбер CSV' },
    'copy_edges': { en: 'Copy Edges', ru: 'Копировать рёбра' },
    'paste_edges': { en: 'Paste Edges', ru: 'Вставить рёбра' },
    'matrix_csv': { en: 'Matrix CSV', ru: 'Матрица CSV' },
    'export_matrix_csv': { en: 'Export Matrix CSV', ru: 'Экспорт матрицы CSV' },
    'import_matrix_csv': { en: 'Import Matrix CSV', ru: 'Импорт матрицы CSV' },
    'copy_matrix': { en: 'Copy Matrix', ru: 'Копировать матрицу' },
    'paste_matrix': { en: 'Paste Matrix', ru: 'Вставить матрицу' },
    'nodes_csv': { en: 'Nodes CSV', ru: 'Узлы CSV' },
    'export_nodes_csv': { en: 'Export Nodes CSV', ru: 'Экспорт узлов CSV' },
    'import_nodes_csv': { en: 'Import Nodes CSV', ru: 'Импорт узлов CSV' },
    'copy_nodes': { en: 'Copy Nodes', ru: 'Копировать узлы' },
    'paste_nodes': { en: 'Paste Nodes', ru: 'Вставить узлы' },
    'import_export_desc': { en: 'Every format supports export (preview + copy + download), clipboard copy, clipboard paste, and file import. Use "Append" to merge imported nodes/edges into the current graph without changing styles or background.', ru: 'Каждый формат поддерживает экспорт (предпросмотр + копирование + скачивание), копирование в буфер, вставку из буфера и импорт файла. Включите «Добавить», чтобы влить импортированные узлы и рёбра в текущий граф без изменения стилей и фона.' },
    // A partial/legacy Matrix CSV is ambiguous: a symmetric pair of cells is
    // exactly the same shape for one undirected edge and for two opposing
    // directed edges. The reader must say which one it means instead of
    // guessing. Our own exports carry the answer in full-document rows.
    'matrix_import_mode': { en: 'Matrix CSV import interpretation', ru: 'Интерпретация Matrix CSV при импорте' },
    'matrix_mode_cells': { en: 'One edge per cell (mirror cells stay two edges)', ru: 'Одно ребро на ячейку (зеркальные ячейки дают два ребра)' },
    'matrix_mode_mirror': { en: 'Mirror cells are one undirected edge', ru: 'Зеркальные ячейки — одно неориентированное ребро' },
    'matrix_csv_note': {
      en: 'Our CSV exports can carry the complete graph in extra rows, so an unedited all-sections export/import round-trip is lossless. The export preview has checkboxes for each document section: keep them all for a lossless copy, uncheck them all for a spreadsheet-clean grid, or keep a subset to patch just those parts on import. A hand-written or older CSV is partial: Matrix CSV stores only weights, and mirror cells cannot say whether they were one undirected edge or two directed ones — choose the interpretation for those files.',
      ru: 'Экспорт CSV из приложения может содержать полный граф в дополнительных строках, поэтому неизменённый экспорт со всеми разделами и импорт проходят без потерь. В окне экспорта есть флажки для каждого раздела: оставьте все для копии без потерь, снимите все для чистой таблицы или выберите часть, чтобы при импорте обновить только её. CSV, созданный вручную или старой версией, неполон: Matrix CSV хранит только веса, а зеркальные ячейки не позволяют отличить одно неориентированное ребро от двух встречных — выберите интерпретацию для таких файлов.'
    },
    'csv_document_note': {
      en: 'This CSV includes extra rows holding the complete graph in every document section (nodes, edges, direction, styles, ids, custom attributes, settings and title). Importing it restores everything losslessly. Change the checkboxes above to keep a clean grid or only some sections; editing the text itself turns it into a plain CSV and the appendix is ignored.',
      ru: 'Этот CSV содержит дополнительные строки с полным графом во всех разделах документа (узлы, рёбра, направление, стили, идентификаторы, пользовательские атрибуты, настройки и заголовок). Импорт восстанавливает всё без потерь. Измените флажки выше, чтобы оставить чистую таблицу или только часть разделов; при правке самого текста дополнение будет отброшено и файл станет обычным CSV.'
    },
    'csv_document_edited_note': {
      en: 'You edited a CSV that carries extra document rows. The appendix no longer matches your text, so it is dropped when you Import, Copy or Download, and the visible table is treated as a partial CSV. Regenerate with the checkboxes, or keep the text unchanged, for the appendix to apply.',
      ru: 'Вы изменили CSV с дополнительными строками документа. Дополнение больше не соответствует тексту, поэтому при импорте, копировании и скачивании оно отбрасывается, а видимая таблица считается неполным CSV. Создайте файл заново через флажки или оставьте текст без изменений, чтобы дополнение применилось.'
    },
    'csv_export_stale_dropped': {
      en: 'The appendix no longer matched your edits, so it was dropped from the copied/downloaded file. The visible table is stored as a partial CSV.',
      ru: 'Дополнение не соответствовало вашим правкам, поэтому оно исключено из скопированного или скачанного файла. Видимая таблица сохранена как неполный CSV.'
    },
    'csv_document_incomplete': {
      en: 'The CSV appendix is incomplete: no readable document sections were found. Nothing was imported; re-export with at least one section.',
      ru: 'Дополнение CSV неполно: не найдено ни одного читаемого раздела. Импорт не выполнен; выполните экспорт хотя бы с одним разделом.'
    },
    'csv_appendix_truncated': {
      en: 'This CSV appendix is truncated: {sections} says how many rows it holds, but fewer arrived, so the file stops in the middle of the document (a cut-off copy or paste). Nothing was imported.',
      ru: 'Дополнение CSV обрезано: раздел «{sections}» сообщает число строк, но пришло меньше — файл обрывается посередине документа (неполная копия или вставка). Импорт не выполнен.'
    },
    'csv_appendix_rows_mismatch': {
      en: 'This CSV appendix is damaged: a section header does not match the rows that follow it. The file cannot be read reliably, so nothing was imported.',
      ru: 'Дополнение CSV повреждено: заголовок раздела не соответствует следующим за ним строкам. Надёжно прочитать файл невозможно, поэтому импорт не выполнен.'
    },
    'csv_preview_foreign_note': {
      en: 'This CSV came from another document, so its own appendix is kept: Import replaces the graph with exactly what it holds. The checkboxes apply to this document\'s export only, and Copy/Download of edited text still drops a stale appendix.',
      ru: 'Этот CSV из другого документа, поэтому его собственное дополнение сохраняется: импорт заменяет граф ровно тем, что в нём записано. Флажки относятся только к экспорту текущего документа, а при копировании или скачивании изменённого текста устаревшее дополнение по-прежнему отбрасывается.'
    },
    'csv_preview_foreign_keys_missing': {
      en: 'A complete CSV can restore the other document\'s definitions only when the definitions section is checked here, and this export does not include it. Tick "Custom attribute definitions" and export again.',
      ru: 'Полностью восстановить определения другого документа можно, только если здесь включён раздел определений, а в этом экспорте его нет. Включите «Определения пользовательских атрибутов» и выполните экспорт заново.'
    },
    'csv_export_too_large': {
      en: 'This document is larger than the {mb} MiB a CSV import accepts, so this export cannot be re-imported. Use JSON for a lossless copy, or export a clean grid / fewer sections.',
      ru: 'Документ больше {mb} МиБ, которые принимает импорт CSV, поэтому этот экспорт не удастся импортировать обратно. Для копии без потерь используйте JSON или экспортируйте чистую таблицу либо меньше разделов.'
    },
    'csv_declared_count_ignored': {
      en: 'The row counts in this appendix are inconsistent, so they were ignored and the file was imported as written.',
      ru: 'Счётчики строк в дополнении несогласованы, поэтому они проигнорированы, а файл импортирован как есть.'
    },
    'csv_grid_only_note': {
      en: 'This CSV contains only the visible table, so it opens as a clean grid in a spreadsheet and imports as a partial CSV. Keep all sections checked for a lossless app copy.',
      ru: 'В этом CSV только видимая таблица: в табличном редакторе она откроется чистой сеткой, а при импорте будет считаться неполным CSV. Для копии без потерь оставьте все разделы включёнными.'
    },
    'csv_partial_note': {
      en: 'This CSV keeps only: {sections}. Importing it updates those parts of the current graph and leaves the rest (including your view and selection) unchanged; Append is ignored for such files.',
      ru: 'Этот CSV сохраняет только: {sections}. Импорт обновит эти части текущего графа, остальное (включая вид и выделение) останется без изменений; режим «Добавить» для таких файлов игнорируется.'
    },
    'csv_export_options': { en: 'CSV export contents', ru: 'Состав CSV при экспорте' },
    'csv_export_visible_table': { en: 'Visible table (always kept)', ru: 'Видимая таблица (сохраняется всегда)' },
    'csv_export_meta': { en: 'Title, counters & extent', ru: 'Заголовок, счётчики и границы' },
    'csv_export_settings': { en: 'Settings & styles', ru: 'Настройки и стили' },
    'csv_export_graph_custom': { en: 'Graph custom values', ru: 'Значения атрибутов графа' },
    'csv_export_attributes': { en: 'Custom attribute definitions', ru: 'Определения пользовательских атрибутов' },
    'csv_export_nodes': { en: 'Nodes (positions, ids, styles, values)', ru: 'Узлы (позиции, идентификаторы, стили, значения)' },
    'csv_export_edges': { en: 'Edges (direction, ids, styles, values)', ru: 'Рёбра (направление, идентификаторы, стили, значения)' },
    'csv_export_options_hint': {
      en: 'All sections are kept by default for a lossless app copy. Uncheck them all for a spreadsheet-clean grid; a file with only some sections updates just those parts and keeps the rest of the current graph.',
      ru: 'По умолчанию сохраняются все разделы — получается копия без потерь. Снимите все флажки, чтобы получить чистую таблицу для табличного редактора; файл с частью разделов обновит только их, остальная часть текущего графа сохранится.'
    },
    'csv_section_meta': { en: 'title/counters', ru: 'заголовок/счётчики' },
    'csv_section_settings': { en: 'settings/styles', ru: 'настройки/стили' },
    'csv_section_graph_custom': { en: 'graph custom values', ru: 'значения атрибутов графа' },
    'csv_section_attributes': { en: 'attribute definitions', ru: 'определения атрибутов' },
    'csv_section_nodes': { en: 'nodes', ru: 'узлы' },
    'csv_section_edges': { en: 'edges', ru: 'рёбра' },
    'apply_csv_sections': {
      en: 'Apply the included CSV sections ({sections}) to the current graph? Parts not included are kept; Append is ignored for this file.',
      ru: 'Применить включённые разделы CSV ({sections}) к текущему графу? Остальные части сохранятся; режим «Добавить» для этого файла игнорируется.'
    },
    'csv_import_too_large': {
      en: 'This CSV is {mb} MB, larger than the {limit} MB CSV import limit.',
      ru: 'Этот CSV занимает {mb} МБ — больше предела импорта CSV ({limit} МБ).'
    },
    'matrix_csv_legacy_note': {
      en: 'This CSV has no document sections, so it is partial: Matrix CSV holds only weights and cannot preserve edge direction. Choose the interpretation in Data → Import / export, use the export checkboxes for a clean grid, or use JSON for a lossless copy.',
      ru: 'В этом CSV нет разделов документа, поэтому он неполон: Matrix CSV хранит только веса и не сохраняет направление рёбер. Выберите интерпретацию во вкладке «Данные» → «Импорт / экспорт», настройте флажки экспорта для чистой таблицы или используйте JSON для копии без потерь.'
    },
    'import_modal_edges_note': {
      en: 'A plain Edges CSV (no document sections) replaces the current edges; nodes, styles and background are kept.',
      ru: 'Обычный Edges CSV (без разделов документа) заменит текущие рёбра; узлы, стили и фон сохранятся.'
    },
    'import_modal_nodes_note': {
      en: 'A plain Nodes CSV (no document sections) replaces the current nodes and removes the current edges.',
      ru: 'Обычный Nodes CSV (без разделов документа) заменит текущие узлы и удалит текущие рёбра.'
    },
    'layout_view': { en: 'Layout and view', ru: 'Раскладка и вид' },
    'layout_circle': { en: 'Circle', ru: 'Круг' },
    'grid': { en: 'Grid', ru: 'Сетка' },
    'relax': { en: 'Relax', ru: 'Силовая' },
    'fit_view': { en: 'Fit view', ru: 'Вписать' },
    'center_on_sel': { en: 'Center on sel.', ru: 'Центрировать' },
    'center_on_sel_title': { en: 'Center the view on the single selected node', ru: 'Центрировать вид на выбранном узле' },
    'pane_sizes': { en: 'Pane sizes', ru: 'Размеры панелей' },
    'canvas_share': { en: 'Canvas (%)', ru: 'Холст (%)' },
    'matrix_share': { en: 'Matrix (%)', ru: 'Матрица (%)' },
    'pane_drag_enabled': { en: 'Resize by dragging', ru: 'Изменять размер перетаскиванием' },
    'pane_drag_size': { en: 'Drag zone (px)', ru: 'Зона перетаскивания (пкс)' },
    'pane_sizes_hint': { en: 'The data area gets the rest of the canvas split. The edge list gets the rest of the matrix split. Show both sides of a split to edit its size.', ru: 'Оставшееся место в области холста занимают панели данных, а рядом с матрицей — список рёбер. Чтобы изменить размер, покажите обе стороны разделителя.' },
    'camera_position': { en: 'Camera position', ru: 'Позиция камеры' },
    'center_x': { en: 'Center X', ru: 'Центр X' },
    'center_y': { en: 'Center Y', ru: 'Центр Y' },
    'apply': { en: 'Apply', ru: 'Применить' },
    'fit': { en: 'Fit', ru: 'Вписать' },
    'reset_100': { en: 'Reset 100%', ru: 'Сброс до 100%' },
    'camera_width': { en: 'Width', ru: 'Ширина' },
    'camera_height': { en: 'Height', ru: 'Высота' },
    'camera_hint': { en: 'Width/Height control zoom (smaller = zoomed in). Apply pans and zooms precisely.', ru: 'Ширина и высота задают масштаб (меньше — ближе). «Применить» точно переносит и масштабирует вид.' },
    'reliability_options': { en: 'Reliability options', ru: 'Настройки надёжности' },
    'autosave': { en: 'Autosave to this browser', ru: 'Автосохранение в этом браузере' },
    'matrix_limit': { en: 'Matrix render limit', ru: 'Лимит отображения матрицы' },
    'edge_list_page_size': { en: 'Edge rows per page', ru: 'Строк рёбер на страницу' },
    'performance_limits_desc': { en: 'Raise these limits on faster computers. Large editable tables can temporarily block the browser.', ru: 'Увеличьте лимиты на быстрых компьютерах. Большие редактируемые таблицы могут временно заблокировать браузер.' },

    // --- Performance tab ---
    'text_rendering': { en: 'Text rendering', ru: 'Отрисовка текста' },
    'perf_limits': { en: 'Performance limits', ru: 'Лимиты производительности' },

    // --- Help tab ---
    'quick_help': { en: 'Quick help', ru: 'Краткая справка' },
    'help_node': { en: '<b>Node:</b> choose Node mode, then click the canvas. In Node mode you can also drag existing nodes to reposition them (Blender-style).', ru: '<b>Узел:</b> выберите режим Узел, затем кликните по холсту. В режиме Узел можно также перетаскивать существующие узлы (в стиле Blender).' },
    'help_edge': { en: '<b>Edge:</b> choose Edge mode, then drag from a source node to a target node. On touch screens, tap a source node, then tap a target node.', ru: '<b>Ребро:</b> выберите режим Ребро, затем перетащите от исходного узла к целевому. На сенсорных экранах — нажмите исходный, затем целевой узел.' },
    'help_move_nodes': { en: '<b>Move nodes:</b> choose Select or Node mode and drag nodes.', ru: '<b>Перемещение узлов:</b> выберите режим Выбор или Узел и перетаскивайте узлы.' },
    'help_gizmo': { en: '<b>Transform gizmo:</b> with nodes selected in Select mode, use the gizmo row (keys <span class="kbd">1</span>–<span class="kbd">4</span>) to translate, rotate, scale or rect-stretch the <i>positions</i> of the selected nodes — node sizes and styles never change. Drag the pivot dot in Rotate/Scale to move the rotation centre (double-click resets it). <span class="kbd">Shift</span> snaps rotation to 15° and locks scale/rect proportions; <span class="kbd">Alt</span> stretches the rect from its centre; <span class="kbd">Esc</span> cancels a gizmo drag. Arrow keys nudge the selection (Shift = bigger step; grid step when snap is on). Key <span class="kbd">G</span> shows/hides the gizmo.', ru: '<b>Гизмо трансформации:</b> когда узлы выбраны в режиме Выбор, строка гизмо (клавиши <span class="kbd">1</span>–<span class="kbd">4</span>) перемещает, вращает, масштабирует или растягивает рамкой <i>позиции</i> выбранных узлов — размеры и стили узлов не меняются. Точку опоры в Вращении/Масштабе можно перетащить, чтобы сместить центр (двойной клик — сброс). <span class="kbd">Shift</span> — шаг вращения 15° и фиксация пропорций; <span class="kbd">Alt</span> — растягивание рамки от центра; <span class="kbd">Esc</span> — отмена перетаскивания гизмо. Стрелки сдвигают выделение (Shift = больший шаг; при привязке — шаг сетки). Клавиша <span class="kbd">G</span> показывает/скрывает гизмо.' },
    'help_move_canvas': { en: '<b>Move canvas:</b> choose Move mode, hold <span class="kbd">Space</span>, or drag with <span class="kbd">RMB</span>/<span class="kbd">MMB</span> in any mode. On touch screens, pinch to zoom and pan.', ru: '<b>Перемещение холста:</b> выберите режим «Перемещение», удерживайте <span class="kbd">Пробел</span> или перетаскивайте холст <span class="kbd">ПКМ</span>/<span class="kbd">СКМ</span> в любом режиме. На сенсорных экранах масштабируйте и панорамируйте щипком.' },
    'help_center_edge': { en: '<b>Center on edge:</b> in Move mode, click an edge — the view centers on whichever endpoint is further from the current view center.', ru: '<b>Центрирование по ребру:</b> в режиме «Перемещение» нажмите на ребро — вид центрируется на том его конце, который дальше от центра экрана.' },
    'help_adjust_numbers': { en: '<b>Adjust numbers:</b> hover any numeric field with a ⇆ handle and drag horizontally to change the value (Shift = fine). Type directly to enter an exact value.', ru: '<b>Изменение чисел:</b> наведите на числовое поле с рукояткой ⇆ и тяните по горизонтали, чтобы изменить значение (Shift — точнее). Точное значение можно ввести вручную.' },
    'help_matrix_editing': { en: '<b>Matrix editing:</b> click a cell once to select it without triggering the keyboard; click again to edit it. This lets you select on mobile without the on-screen keyboard popping up.', ru: '<b>Редактирование матрицы:</b> кликните по ячейке один раз для выбора без вызова клавиатуры; кликните снова для редактирования. Это позволяет выбирать на мобильных без всплывающей клавиатуры.' },
    'help_zoom': { en: '<b>Zoom:</b> mouse wheel / trackpad over the canvas, or pinch on mobile/tablet. Camera position can also be set numerically in the Data tab.', ru: '<b>Масштаб:</b> колесо мыши или трекпад над холстом, щипок на мобильных и планшетах. Положение камеры можно задать числами во вкладке «Данные».' },
    'help_exports': { en: '<b>Exports:</b> every format (JSON, DOT, GraphML, Edges/Matrix/Nodes CSV) supports both file download and copy-to-clipboard.', ru: '<b>Экспорт:</b> каждый формат (JSON, DOT, GraphML, Рёбра/Матрица/Узлы CSV) поддерживает скачивание файла и копирование в буфер.' },
    'help_render_backend': { en: '<b>Rendering backend:</b> SVG/DOM is the default and fallback. In Settings → Rendering backend you can opt into the WebGL backend (persisted). When active, the graph uses a WebGL canvas for drawing while keeping SVG hit-testing/interaction, and the matrix/edge list use canvas renderers to materially reduce DOM element count on large graphs. If WebGL is unavailable or the context is lost, the editor falls back to SVG/DOM automatically and keeps your data/selection. Known limitations: canvas matrix/edge-list rendering is visual (keyboard navigation and an overlay editor are supported, but it is not a full DOM table), and the WebGL graph renderer is an opt-in preview that may differ slightly from SVG in text/shape details.', ru: '<b>Движок отрисовки:</b> SVG/DOM — режим по умолчанию и резервный. В Настройках → Движок отрисовки можно включить WebGL-бэкенд (сохраняется). При включении граф рисуется на WebGL canvas, но хит-тест/взаимодействие остаются на SVG, а матрица и список рёбер используют canvas-рендереры, чтобы заметно уменьшить число DOM-элементов на больших графах. Если WebGL недоступен или контекст потерян, редактор автоматически возвращается к SVG/DOM и сохраняет данные/выделение. Ограничения: canvas-рендер матрицы/списка рёбер визуальный (есть навигация с клавиатуры и overlay-редактор, но это не полноценная DOM-таблица), а WebGL-рендер графа — opt-in preview и может немного отличаться от SVG в деталях текста/фигур.' },
    'help_matrix_csv': {
      en: '<b>CSV exports are configurable:</b> the export preview starts with every document section checked, so an unedited export restores nodes, edges, direction, styles, ids, custom attributes, settings and title losslessly. Uncheck all sections for a spreadsheet-clean adjacency grid, or keep a subset to patch only those parts on import (the camera and your selection are kept). Editing the preview drops the stale appendix from Import, Copy and Download. A hand-written or older CSV is partial: Matrix CSV holds only weights, and a mirror pair of cells is ambiguous, so pick the interpretation in Data → Import / export for those files.',
      ru: '<b>Экспорт CSV настраивается:</b> в окне экспорта по умолчанию включены все разделы документа, поэтому неизменённый экспорт без потерь восстанавливает узлы, рёбра, направление, стили, идентификаторы, пользовательские атрибуты, настройки и заголовок. Снимите все флажки, чтобы получить чистую матрицу смежности для табличного редактора, или оставьте часть разделов, чтобы при импорте обновить только их (вид и выделение сохраняются). При правке текста дополнение не попадает в импорт, копирование и скачивание. Созданный вручную или старый CSV неполон: Matrix CSV хранит только веса, а зеркальные ячейки неоднозначны — выберите интерпретацию во вкладке «Данные» → «Импорт / экспорт» для таких файлов.'
    },
    'help_copy_paste': { en: '<b>Copy / paste selection:</b> <span class="kbd">Ctrl+C</span> copies the selected nodes with the edges between them, <span class="kbd">Ctrl+X</span> cuts, <span class="kbd">Ctrl+D</span> duplicates in place, <span class="kbd">Ctrl+V</span> pastes with an offset (also across tabs, via the system clipboard). <span class="kbd">Ctrl+Alt+V</span> (or <span class="kbd">Ctrl+Shift+V</span>) pastes <b>in place</b>: at the copied coordinates, reusing nodes and edges whose ids already exist and updating only the carried values. Edges with only one endpoint in the selection are restored on paste when the other endpoint still exists — see "Preserve dangling edges" in the Edit tab.', ru: '<b>Копирование / вставка выделения:</b> <span class="kbd">Ctrl+C</span> копирует выбранные узлы с рёбрами между ними, <span class="kbd">Ctrl+X</span> вырезает, <span class="kbd">Ctrl+D</span> дублирует на месте, <span class="kbd">Ctrl+V</span> вставляет со смещением (также между вкладками, через системный буфер). <span class="kbd">Ctrl+Alt+V (или Ctrl+Shift+V)</span> вставляет <b>на месте</b>: по исходным координатам, используя существующие узлы и рёбра с теми же id и изменяя только перенесённые значения. Рёбра только с одним концом в выделении восстанавливаются при вставке, если второй конец существует — см. «Сохранять висящие рёбра» во вкладке Правка.' },
    'hotkeys': { en: 'Hotkeys', ru: 'Горячие клавиши' },
    'reset_defaults': { en: 'Reset to defaults', ru: 'Сбросить по умолчанию' },
    'hotkeys_desc': { en: 'Click a key field, then press any key. Backspace/Delete clears. Escape cancels. Undo/Redo are prefixed with Ctrl/⌘ automatically.', ru: 'Нажмите на поле клавиши и введите новую комбинацию. Backspace/Delete очищает поле, Escape отменяет ввод. К «Отменить» и «Повторить» сочетание Ctrl/⌘ добавляется автоматически.' },
    'hk_gizmo_move': { en: 'Gizmo: translate', ru: 'Гизмо: перемещение' },
    'hk_gizmo_rotate': { en: 'Gizmo: rotate', ru: 'Гизмо: вращение' },
    'hk_gizmo_scale': { en: 'Gizmo: scale', ru: 'Гизмо: масштаб' },
    'hk_gizmo_rect': { en: 'Gizmo: rect', ru: 'Гизмо: рамка' },
    'hk_gizmo_toggle': { en: 'Gizmo: show/hide', ru: 'Гизмо: показать/скрыть' },
    'hk_select': { en: 'Select mode', ru: 'Режим выбора' },
    'hk_move': { en: 'Move mode', ru: 'Режим перемещения' },
    'hk_node': { en: 'Node mode', ru: 'Режим узла' },
    'hk_edge': { en: 'Edge mode', ru: 'Режим ребра' },
    'hk_delete': { en: 'Delete selection', ru: 'Удалить выбранное' },
    'hk_pan': { en: 'Pan (hold)', ru: 'Панорамирование (удерживать)' },
    'hk_undo': { en: 'Undo (Ctrl+)', ru: 'Отменить (Ctrl/⌘)' },
    'hk_redo': { en: 'Redo (Ctrl+)', ru: 'Повторить (Ctrl/⌘)' },
    'whats_improved': { en: "What's improved", ru: 'Что улучшено' },
    'improved_1': { en: 'Single-file/offline preview: no external fonts, CSS, or icons required.', ru: 'Один файл, работа офлайн: внешние шрифты, CSS и иконки не нужны.' },
    'improved_2': { en: 'Robust undo/redo, autosave, import validation, and safe CSV downloads.', ru: 'Надёжные отмена и повтор, автосохранение, проверка импорта и безопасное скачивание CSV.' },
    'improved_3': { en: 'Pan/zoom canvas, snap-to-grid, fit view, and layout helpers.', ru: 'Панорамирование и масштабирование холста, привязка к сетке, вписывание вида и раскладки.' },
    'improved_4': { en: 'CSV exports for edges, nodes, and adjacency matrix; copy-to-clipboard for every format.', ru: 'CSV-экспорт рёбер, узлов и матрицы смежности; копирование в буфер для каждого формата.' },
    'improved_5': { en: 'Blender-style drag-to-change numeric inputs for node coordinates.', ru: 'Изменение координат узлов перетаскиванием чисел — как в Blender.' },
    'improved_6': { en: 'Configurable hotkeys, camera position inputs, and center-on-selection.', ru: 'Настраиваемые горячие клавиши, ввод позиции камеры и центрирование на выделении.' },
    'improved_7': { en: 'Matrix cells require a selection click before editing — no more mobile-keyboard surprises.', ru: 'Ячейку матрицы сначала нужно выбрать кликом и только потом править — экранная клавиатура больше не выскакивает неожиданно.' },

    // --- Canvas HUD ---
    'ready': { en: 'Ready', ru: 'Готово' },
    'graph_canvas': { en: 'Interactive graph editor canvas', ru: 'Интерактивный холст редактора графов' },
    'zoom_in': { en: 'Zoom in', ru: 'Приблизить' },
    'zoom_out': { en: 'Zoom out', ru: 'Отдалить' },
    'reset_zoom': { en: 'Reset zoom', ru: 'Сбросить масштаб' },
    'empty_hint': { en: 'Choose Node, then click the canvas — or open Help to load the sample graph.', ru: 'Выберите режим «Узел» и нажмите на холст — или откройте «Справку», чтобы загрузить пример.' },

    // --- Matrix panel ---
    'adjacency_matrix': { en: 'Adjacency matrix', ru: 'Матрица смежности' },
    'matrix_view': { en: 'Matrix view', ru: 'Вид матрицы' },
    'matrix_view_title': { en: 'Set visible matrix dimension. Smaller values do not delete graph nodes.', ru: 'Задать видимую размерность матрицы. Меньшие значения не удаляют узлы графа.' },
    'set_dimensions': { en: 'Set dimensions', ru: 'Задать размерность' },
    'set_dim_title': { en: 'Resize matrix view without deleting or rearranging existing graph', ru: 'Изменить размер матрицы без удаления или перестановки графа' },
    'add_node': { en: 'Add node', ru: 'Добавить узел' },
    'insert_before_sel': { en: 'Insert before selected', ru: 'Вставить перед выделенными' },
    'insert_title': { en: 'Insert a new node before each selected node', ru: 'Вставить новый узел перед каждым выбранным' },
    'sort_by_id': { en: 'Sort by ID', ru: 'Сортировать по ID' },
    'sort_by_id_title': { en: 'Sort nodes by ID', ru: 'Сортировать узлы по ID' },
    'sort_by_label': { en: 'Sort by label', ru: 'Сортировать по метке' },
    'sort_by_label_title': { en: 'Sort nodes by label', ru: 'Сортировать узлы по метке' },
    'renumber_order': { en: 'Renumber order', ru: 'Перенумеровать порядок' },
    'renumber_title': { en: 'Renumber node order sequentially (0,1,2,...) by current position', ru: 'Перенумеровать порядок узлов (0,1,2,...) по текущей позиции' },
    'clear_edges': { en: 'Clear edges', ru: 'Очистить рёбра' },
    'visible_range': { en: 'Visible range (by order):', ru: 'Видимый диапазон (по порядку):' },
    'range_start': { en: 'Start', ru: 'Начало' },
    'range_end': { en: 'End', ru: 'Конец' },
    'range_start_title': { en: 'Start of visible node order range', ru: 'Начало видимого диапазона порядка узлов' },
    'range_end_title': { en: 'End of visible node order range (inclusive)', ru: 'Конец видимого диапазона порядка узлов (включительно)' },
    'apply_range_title': { en: 'Apply visible range filter to matrix, edge list, and graph', ru: 'Применить фильтр видимого диапазона к матрице, списку рёбер и графу' },
    'show_all': { en: 'Show all', ru: 'Показать все' },
    'show_all_title': { en: 'Show all nodes (clear visible range)', ru: 'Показать все узлы (очистить видимый диапазон)' },
    'no_nodes_yet': { en: 'No nodes yet.', ru: 'Узлов пока нет.' },
    'no_edges_yet': { en: 'No edges yet.', ru: 'Рёбер пока нет.' },
    'no_nodes_range': { en: 'No nodes in visible range.', ru: 'Нет узлов в видимом диапазоне.' },
    'no_edges_range': { en: 'No edges in visible range.', ru: 'Нет рёбер в видимом диапазоне.' },
    'n_edges': { en: '{n:edge}', ru: '{n:edge}' },
    // --- Matrix / edge-list notes (inline in rendering) ---
    'matrix_note_hidden': { en: 'hidden ({n} of {total:node})', ru: 'скрыто ({n} из {total:node})' },
    'matrix_note_range': { en: '{n}×{n} (range {start}–{end} of {total})', ru: '{n}×{n} (диапазон {start}–{end} из {total})' },
    'matrix_note_end': { en: 'end', ru: 'конец' },
    'matrix_note_view': { en: '{n}×{n} view of {total:node}', ru: '{n}×{n} — вид {total:node}' },
    'edge_list_showing': { en: ' · showing {n}', ru: ' · показано {n}' },
    'edge_list_more': { en: 'Show {n} more', ru: 'Показать ещё {n}' },
    'visible_count': { en: '({n}/{total} visible)', ru: '({n}/{total} видимо)' },
    'n_edges_filtered': { en: '{n}/{m} edges (filtered by visible range)', ru: '{n}/{m} рёбер (фильтр по диапазону)' },

    // --- Edge list ---
    'edge_list': { en: 'Edge list', ru: 'Список рёбер' },
    'col_num': { en: '#', ru: '№' },
    'col_id': { en: 'ID', ru: 'ID' },
    'col_from': { en: 'From', ru: 'От' },
    'col_to': { en: 'To', ru: 'К' },
    'col_weight': { en: 'Weight', ru: 'Вес' },
    'col_label': { en: 'Label', ru: 'Метка' },
    'col_type': { en: 'Type', ru: 'Тип' },
    'col_dir': { en: 'Dir', ru: 'Направл.' },
    'col_stroke': { en: 'Stroke', ru: 'Обводка' },
    'move_up': { en: 'Move up', ru: 'Переместить вверх' },
    'move_down': { en: 'Move down', ru: 'Переместить вниз' },
    'move_left': { en: 'Move left', ru: 'Переместить влево' },
    'move_right': { en: 'Move right', ru: 'Переместить вправо' },
    'matrix_node_hint': { en: 'Click to select node; click again to rename', ru: 'Нажмите, чтобы выбрать узел; повторно — чтобы переименовать' },
    'matrix_cell_hint': { en: 'Click to select the edges in this cell; click again to edit the weights', ru: 'Нажмите, чтобы выбрать рёбра в ячейке; нажмите повторно, чтобы изменить веса' },
    'edge_id_hint': { en: 'Click to select edge; edit to change ID', ru: 'Нажмите, чтобы выбрать ребро; измените поле, чтобы сменить ID' },
    'edge_from_hint': { en: 'Source: {node} — type a node label or ID to reassign', ru: 'Источник: {node} — введите метку или ID узла, чтобы переназначить' },
    'edge_to_hint': { en: 'Target: {node} — type a node label or ID to reassign', ru: 'Цель: {node} — введите метку или ID узла, чтобы переназначить' },
    'edit_weight': { en: 'Edit weight', ru: 'Изменить вес' },
    'edit_label': { en: 'Edit label', ru: 'Изменить метку' },
    'edit_type': { en: 'Edit type', ru: 'Изменить тип' },
    'edge_color': { en: 'Edge color', ru: 'Цвет ребра' },
    'sort_edge_id': { en: 'Sort by ID', ru: 'Сортировать по ID' },
    'sort_edge_from': { en: 'Sort by from', ru: 'Сортировать по источнику' },
    'sort_edge_to': { en: 'Sort by to', ru: 'Сортировать по цели' },
    'sort_edge_id_title': { en: 'Sort edges by ID', ru: 'Сортировать рёбра по ID' },
    'sort_edge_from_title': { en: 'Sort edges by source node order', ru: 'Сортировать рёбра по порядку источника' },
    'sort_edge_to_title': { en: 'Sort edges by target node order', ru: 'Сортировать рёбра по порядку цели' },

    // --- Presets overlay ---
    'style_presets': { en: 'Style presets', ru: 'Пресеты стилей' },
    'save_from_sel': { en: 'Save from selection', ru: 'Сохранить из выделения' },
    'close': { en: 'Close', ru: 'Закрыть' },
    'presets_desc': { en: 'Click a preset to apply its style to the current selection. Use "Save from selection" with a node or edge selected to create a new preset.', ru: 'Нажмите на пресет, чтобы применить его стиль к выделению. Чтобы создать новый пресет, выберите узел или ребро и нажмите «Сохранить из выделения».' },
    'no_presets': { en: 'No presets yet. Select a node or edge and click "Save from selection".', ru: 'Пресетов пока нет. Выберите узел или ребро и нажмите «Сохранить из выделения».' },
    'delete_preset': { en: 'Delete preset', ru: 'Удалить пресет' },
    'apply_preset': { en: 'Apply preset to selection', ru: 'Применить пресет к выделению' },

    // --- Export modal ---
    'append': { en: 'Append', ru: 'Добавить' },
    'import_btn': { en: 'Import', ru: 'Импорт' },
    'download': { en: 'Download', ru: 'Скачать' },
    'export_modal_desc': { en: 'Editable — modify the text, or paste content here when clipboard read is blocked, then click Import.', ru: 'Текст можно править: измените его или вставьте содержимое здесь, если браузер блокирует чтение буфера, затем нажмите «Импорт».' },

    // --- Multi-select panel ---
    'selected_n_m': { en: 'Selected {n:node} and {m:edge}.', ru: 'Выбрано: {n:node} и {m:edge}.' },
    'copy_selected': { en: 'Copy', ru: 'Копировать' },
    'cut_selected': { en: 'Cut', ru: 'Вырезать' },
    'duplicate_selected': { en: 'Duplicate', ru: 'Дублировать' },
    'paste': { en: 'Paste', ru: 'Вставить' },
    'paste_title': { en: 'Paste copied nodes and edges (offset)', ru: 'Вставить скопированные узлы и рёбра (со смещением)' },
    'paste_exact': { en: 'Paste in place', ru: 'Вставить на месте' },
    'paste_exact_title': { en: 'Paste at the copied coordinates, reusing existing nodes and edges by id (Ctrl+Alt+V or Ctrl+Shift+V)', ru: 'Вставить по исходным координатам, обновляя существующие узлы и рёбра с тем же id (Ctrl+Alt+V или Ctrl+Shift+V)' },
    'copy_title': { en: 'Copy selected nodes and internal edges (Ctrl+C)', ru: 'Копировать выбранные узлы и внутренние рёбра (Ctrl+C)' },
    'cut_title': { en: 'Cut selected (Ctrl+X)', ru: 'Вырезать выбранное (Ctrl+X)' },
    'duplicate_title': { en: 'Duplicate selected (Ctrl+D)', ru: 'Дублировать выбранное (Ctrl+D)' },
    'copy_preserve_label': { en: 'Preserve dangling edges on paste if target exists', ru: 'Сохранять висящие рёбра при вставке, если цель есть' },
    'copy_preserve_title': { en: 'When on, edges with one endpoint outside the selection are restored on paste only if the external node still exists', ru: 'Когда включено, рёбра с одним концом вне выделения восстанавливаются при вставке только если внешний узел существует' },
    'nodes_n': { en: 'Nodes ({n})', ru: 'Узлы ({n})' },
    'edges_n': { en: 'Edges ({n})', ru: 'Рёбра ({n})' },
  },

  // === Динамические строки (toast, prompt, и т.д.) ===
  dynamic: {
    'undone': { en: 'Undone', ru: 'Отменено' },
    'redone': { en: 'Redone', ru: 'Повторено' },
    'node_added_circle': { en: 'Node added on circle', ru: 'Узел добавлен по кругу' },
    'inserted_n_before': { en: 'Inserted {n:node} before the selection, arranged in a circle', ru: 'Вставлено {n:node} перед выделением, по кругу' },
    'select_matrix_labels_first': { en: 'Select one or more matrix row or column labels first.', ru: 'Сначала выберите одну или несколько меток строк или столбцов матрицы.' },
    'matrix_expanded': { en: 'Matrix expanded to {n}×{n}; the existing graph is preserved', ru: 'Матрица расширена до {n}×{n}; существующий граф сохранён' },
    'matrix_view_set': { en: 'Matrix view set to {n}×{n}; the existing graph of {m:node} is preserved', ru: 'Вид матрицы установлен {n}×{n}; существующий граф из {m:node} сохранён' },
    'matrix_unchanged': { en: 'Matrix set to {n}×{n}; graph unchanged', ru: 'Матрица установлена {n}×{n}; граф без изменений' },
    'node_order_renumbered': { en: 'Node order renumbered', ru: 'Порядок узлов перенумерован' },
    'nodes_sorted_id': { en: 'Nodes sorted by ID', ru: 'Узлы отсортированы по ID' },
    'nodes_sorted_label': { en: 'Nodes sorted by label', ru: 'Узлы отсортированы по метке' },
    'edges_sorted_id': { en: 'Edges sorted by ID', ru: 'Рёбра отсортированы по ID' },
    'edges_sorted_from': { en: 'Edges sorted by source', ru: 'Рёбра отсортированы по источнику' },
    'edges_sorted_to': { en: 'Edges sorted by target', ru: 'Рёбра отсортированы по цели' },
    'deleted_n_m': { en: 'Deleted {n:node} and {m:edge}', ru: 'Удалено: {n:node} и {m:edge}' },
    'selected_n_m': { en: 'Selected {n:node} and {m:edge}', ru: 'Выбрано: {n:node} и {m:edge}' },
    'polygon_selected': { en: 'Polygon selected {n:node} and {m:edge}', ru: 'Многоугольником выбрано: {n:node} и {m:edge}' },
    'polygon_needs_3': { en: 'Polygon needs at least 3 points', ru: 'Для многоугольника нужно минимум 3 точки' },
    'select_at_least_one': { en: 'Select at least one node first.', ru: 'Сначала выберите хотя бы один узел.' },
    'selected_adjacent': { en: 'Selected adjacent items', ru: 'Выбраны смежные элементы' },
    'selected_directed_adj': { en: 'Selected directed adjacent items', ru: 'Выбраны направленные смежные элементы' },
    'imported': { en: '{label} imported', ru: '{label}: импорт выполнен' },
    'imported_n_edges': { en: 'Imported {n:edge}', ru: 'Импортировано: {n:edge}' },
    'imported_n_nodes': { en: 'Imported {n:node}', ru: 'Импортировано: {n:node}' },
    'nothing_to_copy': { en: 'Nothing to copy', ru: 'Нечего копировать' },
    'copied_n_m': { en: 'Copied {n:node}, {m:edge}', ru: 'Скопировано: {n:node}, {m:edge}' },
    'copied_edges': { en: 'Copied {n:edge}', ru: 'Скопировано: {n:edge}' },
    'pasted_n_m': { en: 'Pasted {n:node}, {m:edge}', ru: 'Вставлено: {n:node}, {m:edge}' },
    'pasted_edges': { en: 'Pasted {n:edge}', ru: 'Вставлено: {n:edge}' },
    'pasted_exact_n_m': { en: 'Pasted in place: {n:node}, {m:edge}', ru: 'Вставлено на месте: {n:node}, {m:edge}' },
    'pasted_exact_edges': { en: 'Pasted in place: {n:edge}', ru: 'Вставлено на месте: {n:edge}' },
    'pasted_exact_noop': { en: 'Paste in place: nothing changed', ru: 'Вставка на месте: изменений нет' },
    'paste_cap_nodes': { en: 'Skipped {n:node}: the document limit is {limit}', ru: 'Пропущено: {n:node} — предел документа {limit}' },
    'paste_cap_edges': { en: 'Skipped {n:edge}: the document limit is {limit}', ru: 'Пропущено: {n:edge} — предел документа {limit}' },
    'copy_local_only': { en: 'System copy could not be safely published; the copy is available locally. Try copying again.', ru: 'Не удалось безопасно скопировать в системный буфер; копия доступна локально. Попробуйте скопировать снова.' },
    'copy_compatibility': { en: 'System copy needs Web Locks and site storage. Enable storage or use a supported browser. After Cut, use Undo; alternatively export JSON and import it in the other document.', ru: 'Для системного буфера нужны Web Locks и хранилище сайта. Включите хранилище или используйте поддерживаемый браузер. После вырезания отмените действие; либо экспортируйте JSON и импортируйте в другом документе.' },
    'copy_recovery_needed': { en: 'A previous system copy may still be unresolved. Open Edit → Clipboard recovery for safe recovery instructions.', ru: 'Предыдущее копирование может быть не завершено. Откройте Правка → Восстановление буфера для безопасного восстановления.' },
    'clipboard_recovery_button': { en: 'Clipboard recovery', ru: 'Восстановление буфера' },
    'clipboard_recovery_confirm': { en: 'Only continue after closing ALL Graph Editor tabs and completely restarting the browser. An old clipboard write might otherwise finish later and overwrite newer clipboard contents. Have you completed these steps?', ru: 'Продолжайте только после закрытия ВСЕХ вкладок Graph Editor и полного перезапуска браузера. Иначе старое копирование может завершиться позже и перезаписать новый буфер. Вы выполнили эти действия?' },
    'clipboard_recovery_busy': { en: 'A clipboard write is still active. Close all editor tabs and restart the browser before recovery.', ru: 'Копирование ещё выполняется. Закройте все вкладки редактора и перезапустите браузер перед восстановлением.' },
    'clipboard_recovery_done': { en: 'Clipboard recovery complete. Copy again.', ru: 'Буфер восстановлен. Скопируйте снова.' },
    'clipboard_recovery_none': { en: 'No abandoned clipboard write was found.', ru: 'Незавершённое копирование не найдено.' },
    'clipboard_order_warning': { en: 'Clipboard order between different sites or downloaded copies cannot be verified; this graph may be older than another copy.', ru: 'Порядок копирования между разными сайтами или скачанными копиями нельзя проверить; этот граф может быть старее другой копии.' },
    'paste_local_fallback': { en: 'System clipboard unavailable — pasted the local copy', ru: 'Системный буфер недоступен — вставлена локальная копия' },
    'nodes_reversed': { en: 'Node order reversed', ru: 'Порядок узлов обращён' },
    'nodes_shuffled': { en: 'Node order shuffled', ru: 'Порядок узлов перемешан' },
    'no_edge_data': { en: 'No edge data', ru: 'Нет данных рёбер' },
    'no_matrix_data': { en: 'No matrix data', ru: 'Нет данных матрицы' },
    'no_node_data': { en: 'No node data', ru: 'Нет данных узлов' },
    'csv_needs_cols': { en: 'CSV needs source_id and target_id columns', ru: 'CSV требует колонки source_id и target_id' },
    'dot_legacy_units': { en: 'DOT positions were read as pixels (an older GEP export), so the graph came in {f}× larger than its node sizes — use Fit', ru: 'Позиции DOT прочитаны как пиксели (старый экспорт GEP), граф пришёл в {f}× крупнее размеров узлов — нажмите «Fit»' },
    'csv_ids_renamed': { en: '{n} imported edge id(s) were already taken and got a new id', ru: '{n} id рёбер из файла уже заняты — выданы новые' },
    'clipboard_empty': { en: 'Clipboard is empty', ru: 'Буфер обмена пуст' },
    'collab_title': { en: 'Collaboration server', ru: 'Сервер совместной работы' },
    'collab_help': { en: 'Enter a server address to receive updates automatically. Send publishes the entire graph; unsent edits are never overwritten automatically.', ru: 'Введите адрес сервера для автоматического получения изменений. Отправка публикует весь граф; неотправленные изменения не перезаписываются автоматически.' },
    'collab_address': { en: 'Server address', ru: 'Адрес сервера' },
    'collab_bad_address': { en: 'Enter an absolute HTTP or HTTPS server address without credentials, query or fragment.', ru: 'Введите полный HTTP- или HTTPS-адрес сервера без учётных данных, параметров и фрагмента.' },
    'collab_token': { en: 'Access token', ru: 'Токен доступа' },
    'collab_connect': { en: 'Connect', ru: 'Подключить' },
    'collab_send': { en: 'Send edits', ru: 'Отправить изменения' },
    'collab_reload': { en: 'Use server graph', ru: 'Загрузить граф с сервера' },
    'collab_disconnect': { en: 'Disconnect', ru: 'Отключить' },
    'collab_offline': { en: 'Offline', ru: 'Не подключено' },
    'collab_connected': { en: 'Connected · revision {n}', ru: 'Подключено · версия {n}' },
    'collab_waiting': { en: 'Server update waiting until you finish editing.', ru: 'Обновление сервера ожидает завершения редактирования.' },
    'collab_conflict': { en: 'Server changed. Your local edits are safe; use server graph to discard them.', ru: 'Сервер изменился. Ваши локальные изменения сохранены; загрузка графа с сервера их отменит.' },
    'collab_error': { en: 'Server error: {msg}', ru: 'Ошибка сервера: {msg}' },
    'collab_confirm': { en: 'Replace the local graph with the server graph? Local edits can be recovered with Undo.', ru: 'Заменить локальный граф графом с сервера? Локальные изменения можно восстановить через Отмену.' },
    'collab_empty': { en: 'Connected · server is empty. Send edits to initialize it.', ru: 'Подключено · сервер пуст. Отправьте изменения для его инициализации.' },
    'paste_failed': { en: 'Paste failed: {msg}', ru: 'Ошибка вставки: {msg}' },
    'paste_invalid_fields': { en: 'Ignored {n} invalid clipboard field(s)', ru: 'Некорректные поля буфера обмена пропущены: {n}' },
    'nothing_to_import': { en: 'Nothing to import: {label} contains no nodes or edges', ru: 'Нечего импортировать: {label} не содержит узлов или рёбер' },
    'import_failed': { en: 'Import failed: {msg}', ru: 'Ошибка импорта: {msg}' },
    'import_too_large': { en: 'Import is too large (maximum {mb} MB)', ru: 'Файл импорта слишком большой (максимум {mb} МБ)' },
    'could_not_import': { en: 'Could not import file: {msg}', ru: 'Не удалось импортировать файл: {msg}' },
    'copied': { en: 'Copied', ru: 'Скопировано' },
    'copy_failed': { en: 'Could not copy — select the text and copy it manually', ru: 'Не удалось скопировать — выделите текст и скопируйте вручную' },
    'toast_region': { en: 'Notifications', ru: 'Уведомления' },
    'toast_close': { en: 'Dismiss notification', ru: 'Закрыть уведомление' },
    'download_hint': { en: 'Download "{name}" — if nothing happened, tap "Copy" instead', ru: 'Скачивание «{name}» — если ничего не произошло, нажмите «Копировать»' },
    'textarea_empty': { en: 'Textarea is empty', ru: 'Поле пусто' },
    'sample_loaded': { en: 'Sample graph loaded', ru: 'Загружен пример графа' },
    'replace_with_sample': { en: 'Replace current graph with a sample?', ru: 'Заменить текущий граф примером?' },
    'replace_with_import': { en: 'Replace current graph with imported file?', ru: 'Заменить текущий граф импортированным файлом?' },
    // A partial CSV import does not replace the whole graph. Say exactly what
    // is lost so the generic "Replace current graph" cannot mislead.
    'replace_edges_with_import': {
      en: 'Replace the current edges with the imported Edges CSV? Nodes, styles and background are kept.',
      ru: 'Заменить текущие рёбра импортированными из Edges CSV? Узлы, стили и фон сохранятся.'
    },
    'replace_edges_with_matrix': {
      en: 'Replace the current edges with this partial Matrix CSV? Nodes are kept. Interpretation: {mode}. A matrix without appendix rows cannot store direction — use JSON, or an unedited all-sections app CSV export, for an exact copy.',
      ru: 'Заменить текущие рёбра этим неполным Matrix CSV? Узлы сохранятся. Интерпретация: {mode}. Матрица без дополнительных строк не хранит направление — для точной копии используйте JSON или неизменённый экспорт CSV со всеми разделами.'
    },
    'replace_nodes_with_import': {
      en: 'Replace the current nodes with the imported Nodes CSV? The current edges will be removed.',
      ru: 'Заменить текущие узлы импортированными из Nodes CSV? Текущие рёбра будут удалены.'
    },
    'replace_with_full_csv': {
      en: 'Replace the current graph with the imported CSV? This file carries the complete graph in every document section: nodes, edges, direction, styles, ids, custom attributes, settings and title.',
      ru: 'Заменить текущий граф импортированным CSV? Файл содержит полный граф во всех разделах документа: узлы, рёбра, направление, стили, идентификаторы, пользовательские атрибуты, настройки и заголовок.'
    },
    // FileReader can fail (moved/deleted/locked file, permission error) or be
    // aborted. Without handlers the import just silently does nothing.
    'file_read_failed': {
      en: 'Could not read "{name}": {msg}. Re-select the file (it may have moved, been deleted or be locked), or paste its contents into the export preview and click Import.',
      ru: 'Не удалось прочитать «{name}»: {msg}. Выберите файл заново (он мог переместиться, быть удалён или занят) либо вставьте содержимое в окно экспорта и нажмите «Импорт».'
    },
    'file_read_aborted': {
      en: 'Reading "{name}" was aborted before it finished. Choose the file again to import it.',
      ru: 'Чтение «{name}» прервано до завершения. Выберите файл заново для импорта.'
    },
    'file_read_unknown': { en: 'unknown read error', ru: 'неизвестная ошибка чтения' },
    'file_unnamed': { en: 'the selected file', ru: 'выбранный файл' },
    'clear_entire': { en: 'Clear the entire graph?', ru: 'Очистить весь граф?' },
    'clear_matrix_edges': { en: 'Clear all edges in the adjacency matrix?', ru: 'Очистить все рёбра в матрице смежности?' },
    'node_defaults_applied': { en: 'Node defaults applied to all', ru: 'Значения по умолчанию применены ко всем узлам' },
    'edge_defaults_applied': { en: 'Edge defaults applied to all', ru: 'Значения по умолчанию применены ко всем рёбрам' },
    'saved_style_type': { en: 'Saved style for type "{type}"', ru: 'Сохранён стиль типа «{type}»' },
    'deleted_style_type': { en: 'Deleted style for type "{type}"', ru: 'Удалён стиль типа «{type}»' },
    'cleared_overrides_n': { en: 'Cleared style overrides: {n:node}', ru: 'Очищены переопределения: {n:node}' },
    'no_nodes_type': { en: 'No nodes with that type', ru: 'Нет узлов этого типа' },
    'cleared_overrides_e': { en: 'Cleared style overrides: {n:edge}', ru: 'Очищены переопределения: {n:edge}' },
    'no_edges_type': { en: 'No edges with that type', ru: 'Нет рёбер этого типа' },
    'enter_type_first': { en: 'Enter a type name first', ru: 'Сначала введите имя типа' },
    'select_nodes_edges': { en: 'Select nodes or edges first', ru: 'Сначала выберите узлы или рёбра' },
    'select_node_edge': { en: 'Select a node or edge first', ru: 'Сначала выберите узел или ребро' },
    'preset_applied': { en: 'Preset "{name}" applied to {what}', ru: 'Пресет «{name}» применён: {what}' },
    'preset_saved': { en: 'Preset "{name}" saved', ru: 'Пресет «{name}» сохранён' },
    'preset_name': { en: 'Preset name:', ru: 'Имя пресета:' },
    'preset': { en: 'preset', ru: 'пресет' },
    'camera_updated': { en: 'Camera updated', ru: 'Камера обновлена' },
    'camera_reset': { en: 'Camera reset to 100%', ru: 'Камера сброшена на 100%' },
    'centered_on': { en: 'Centered on {name}', ru: 'Вид центрирован на «{name}»' },
    'select_single_node': { en: 'Select a single node first to center on it', ru: 'Сначала выберите один узел для центрирования' },
    'hotkeys_reset': { en: 'Hotkeys reset to defaults', ru: 'Горячие клавиши сброшены' },
    'source_selected': { en: 'Source {name} selected: tap target', ru: 'Источник «{name}» выбран: нажмите целевой узел' },
    'source_tap_target': { en: 'Source selected. Tap a target node or empty canvas.', ru: 'Источник выбран. Нажмите целевой узел или пустой холст.' },
    'node_label_prompt': { en: 'Node label:', ru: 'Метка узла:' },
    'edge_weight_prompt': { en: 'Edge weight:', ru: 'Вес ребра:' },
    'node_label_hint': { en: 'Leave empty to clear the label.', ru: 'Оставьте пустым, чтобы очистить метку.' },
    'edge_weight_hint': { en: 'Leave empty to remove the weight.', ru: 'Оставьте пустым, чтобы убрать вес.' },
    'preset_name_hint': { en: 'Shown in the preset list.', ru: 'Отображается в списке пресетов.' },
    'drag_to_target': { en: 'Drag to a target node or empty canvas…', ru: 'Перетащите к целевому узлу или на пустой холст…' },
    'pinch_zoom_pan': { en: 'Pinch: zoom and pan', ru: 'Щипок: масштаб и панорамирование' },
    'pan_mode': { en: 'Pan mode', ru: 'Режим панорамирования' },
    'move_mode_drag': { en: 'Move mode: drag canvas to pan', ru: 'Режим перемещения: перетащите холст' },
    'node_mode_click': { en: 'Node mode: click canvas to add', ru: 'Режим узла: клик по холсту' },
    'edge_mode_drag': { en: 'Edge mode: drag to a node or empty canvas', ru: 'Режим ребра: перетащите к узлу или на пустой холст' },
    'select_mode': { en: 'Select mode', ru: 'Режим выбора' },
    'select_tool_mode': { en: '{tool} select mode', ru: 'Режим выбора: {tool}' },
    'selection_tool': { en: '{tool} selection…', ru: 'Выделение: {tool}…' },
    'n_nodes_m_edges': { en: '{n:node} · {m:edge}', ru: '{n:node} · {m:edge}' },
    'no_start_node': { en: 'No start node.', ru: 'Нет стартового узла.' },
    'bfs_order': { en: 'BFS order:', ru: 'Порядок BFS:' },
    'dfs_order': { en: 'DFS order:', ru: 'Порядок DFS:' },
    'dijkstra_from': { en: 'Dijkstra distances from {name}:', ru: 'Расстояния Дейкстры от {name}:' },
    'components_n': { en: 'Weakly connected components ({n}):', ru: 'Слабо связные компоненты ({n}):' },
    'topo_order': { en: 'Topological order:', ru: 'Топологический порядок:' },
    'topo_cycle': { en: 'The directed graph has at least one cycle; no topological ordering exists.', ru: 'Ориентированный граф имеет цикл; топологическая сортировка невозможна.' },
    'topo_undirected': { en: 'Topological sort requires all edges to be directed.', ru: 'Топологическая сортировка возможна только для направленных рёбер.' },
    'graph_statistics': { en: 'Graph statistics', ru: 'Статистика графа' },
    'nodes_label': { en: 'Nodes:', ru: 'Узлы:' },
    'edges_label': { en: 'Edges:', ru: 'Рёбра:' },
    'density': { en: 'Density:', ru: 'Плотность:' },
    'highest_degree': { en: 'Highest degree:', ru: 'Наибольшая степень:' },
    'na': { en: 'n/a', ru: 'н/д' },
    'language_switched': { en: 'Language: English', ru: 'Язык: Русский' },
    // --- Audit fixes: import feedback, layout budget, autosave, a11y labels ---
    'appended_n_m': { en: '{label} appended: {n:node}, {m:edge}', ru: '{label}: добавлено {n:node}, {m:edge}' },
    'appended_n_m_discarded': { en: '{label} appended: {n:node}, {m:edge} (discarded {d:edge} with a missing endpoint)', ru: '{label}: добавлено {n:node}, {m:edge} (отброшено висячих рёбер: {d})' },
    'csv_import_capped': { en: 'Imported {imported}; {dropped} dropped — the document limit is {limit}', ru: 'Импортировано: {imported}; отброшено: {dropped} — предел документа {limit}' },
    'csv_nothing_parsed': { en: 'Nothing could be imported — the document is unchanged', ru: 'Не удалось ничего импортировать — документ не изменён' },
    'csv_import_skipped': { en: 'Imported {imported}; skipped {skipped} entries with unknown nodes', ru: 'Импортировано: {imported}; пропущено записей с неизвестными узлами: {skipped}' },
    'csv_nodes_replaced_edges': { en: 'Imported {n:node}; {e} old edges were dropped together with the replaced graph', ru: 'Импортировано: {n:node}; вместе с заменённым графом удалено старых рёбер: {e}' },
    // Appended to the single matrix-import toast: the format is ambiguous, so
    // the user must be told which interpretation was used (and what it cost).
    'matrix_mirror_applied': {
      en: '{n} mirror pair(s) became one undirected edge each; use an unedited app CSV export or JSON to keep direction',
      ru: '{n} зеркальных пар стали неориентированными рёбрами; для сохранения направления используйте неизменённый экспорт CSV из приложения или JSON'
    },
    'matrix_pairs_ambiguous': {
      en: '{n} mirror pair(s) were imported as separate edges — choose the mirror interpretation if they were undirected',
      ru: '{n} зеркальных пар импортированы как отдельные рёбра — выберите интерпретацию зеркальных пар, если они были неориентированными'
    },
    'matrix_cap_reached': { en: 'The matrix renders at most {cap}×{cap} nodes; the graph was not enlarged further.', ru: 'Матрица отображает не более {cap}×{cap} узлов; граф дальше не увеличивался.' },
    'matrix_hidden_limit': { en: 'Matrix hidden for performance: {total:node} exceed the limit {limit} (the matrix renders at most {cap}). Raise the limit up to {cap}, or use the edge list / Matrix CSV export.', ru: 'Матрица скрыта для производительности: {total:node} превышают лимит {limit} (матрица отображается максимум для {cap}). Поднимите лимит до {cap} или используйте список рёбер или экспорт «Матрица CSV».' },
    'layout_force_reduced': { en: 'Large graph: force layout ran {iter:pass} instead of 180 to stay responsive', ru: 'Большой граф: раскладка выполнена за {iter:pass} вместо 180, чтобы не подвешивать интерфейс' },
    'autosave_failed': { en: 'Autosave failed: browser storage is full or unavailable. Export your graph to keep it.', ru: 'Автосохранение не удалось: хранилище браузера заполнено или недоступно. Экспортируйте граф.' },
    'matrix_corner': { en: 'Row and column nodes', ru: 'Узлы строк и столбцов' },
    'rows_reorder': { en: 'Reorder row', ru: 'Перестановка строки' },
    'dialog_ok': { en: 'OK', ru: 'ОК' },
    'dialog_cancel': { en: 'Cancel', ru: 'Отмена' },
    'dialog_confirm_title': { en: 'Confirm', ru: 'Подтверждение' },
    'no_custom_attrs': { en: 'No custom attributes defined.', ru: 'Пользовательские атрибуты не заданы.' },
    'err_not_node_clipboard': { en: 'the clipboard does not contain nodes', ru: 'в буфере обмена нет узлов' },
    'err_invalid_graphml': { en: 'invalid XML/GraphML', ru: 'некорректный XML/GraphML' },
    'err_empty_graph': { en: 'the input contains no graph (zero nodes found)', ru: 'во вводе не найден граф (ноль узлов)' },
    // An append has to read every incoming id to know which nodes its edges name. A
    // document past that window cannot be appended safely, and guessing would attach
    // edges to the wrong nodes — so it is refused with a reason instead.
    'err_import_too_many_entries': {
      en: 'the input has more than {limit} entries, which is too large to append safely',
      ru: 'во вводе больше {limit} записей — это слишком много для безопасного добавления'
    },
    'err_no_valid_nodes': { en: 'none of the nodes in the input are usable (all entries were empty or malformed)', ru: 'ни один узел во вводе не является корректным (все записи пустые или повреждены)' },
    'camera_readout': { en: 'center ({x}, {y}) · zoom {zoom}%', ru: 'центр ({x}, {y}) · масштаб {zoom}%' },
    'preset_what_nodes': { en: '{n:node}', ru: '{n:node}' },
    'preset_what_edges': { en: '{n:edge}', ru: '{n:edge}' },
    'list_and': { en: ' and ', ru: ' и ' },
  },

  // Текущий язык
  current: 'en',

  // Форма счётного существительного для числа (ru: 1 узел, 2 узла, 5 узлов)
  plural(count, forms: readonly string[]): string {
    const n = Math.abs(Number(count) || 0);
    if (this.current !== 'ru') return n === 1 ? forms[0] : forms[1];
    const mod10 = n % 10, mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return forms[0];
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
    return forms[2];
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
        return `${value} ${this.plural(value, forms)}`;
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
      langCode.textContent = this.current === 'en' ? 'RU' : 'EN';
      // Accessible name must contain the visible label (the code shown), not
      // just the generic "Switch language" action.
      const langBtn = document.getElementById('btnLang');
      if (langBtn) langBtn.setAttribute('aria-label', this.t('lang_switch') + ': ' + langCode.textContent);
    }
    // Обновить title документа
    const titleInput = document.getElementById('docTitleInput') as HTMLInputElement | null;
    if (titleInput && (titleInput.value === 'untitled' || titleInput.value === 'безымянный')) {
      titleInput.value = this.t('doc_title');
    }
  },

  // Переключить язык
  toggle() {
    this.current = this.current === 'en' ? 'ru' : 'en';
    try { localStorage.setItem('graph-editor-lang', this.current); } catch {}
    this.applyAll();
    // Триггерим перерисовку для динамического контента
    window.dispatchEvent(new Event('i18n-change'));
  },

  // Загрузить сохранённый язык
  load() {
    try {
      const saved = localStorage.getItem('graph-editor-lang');
      if (saved === 'ru' || saved === 'en') this.current = saved;
    } catch {}
  }
};


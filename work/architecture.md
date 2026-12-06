# Лабораторная работа 2 — архитектура и интерактивный прототип

**Проект:** приложение для построения 3D-раскладки камер по фотографиям с опорными точками
**Объём:** индивидуальная работа (1 студент)
**Связь с ЛР1:** все решения трассируются к требованиям из `specification.md` (FR-01…FR-14, NFR-01…NFR-03).

---

## 1. Назначение и границы

Приложение позволяет пользователю **вручную** разметить одну и ту же деталь объекта на
нескольких снимках под общим номером и по команде «Компиляция» получить положения камер.
Тяжёлая геометрия (калибровка, триангуляция, PnP + RANSAC) вынесена в **отдельное ядро на
C++/OpenCV**, интерфейс — в **Electron**. Обмен между слоями — **JSON-контракт**.

В границы ЛР2 входят: структурная схема, техстек, UML-диаграммы (use case, activity),
ER-диаграмма, описание интерфейсов, 3 ADR, работающий интерактивный прототип и отчёт о
работе с агентом. Плотная 3D-реконструкция и текстурирование остаются Won't-have (см. ЛР1).

---

## 2. Структурная схема системы

Дерево «что из чего состоит». Каждый модуль отвечает за свой слой и общается с соседями
через описанные в разделе 5 контракты.

```mermaid
flowchart TD
  SYS["Система «Опорные точки»"]

  SYS --> UI["1. UI-слой — Electron Renderer (HTML/CSS/JS)"]
  SYS --> APP["2. Прикладной слой — JS-оркестрация"]
  SYS --> CV["3. CV-ядро — C++ / OpenCV (sidecar-процесс)"]
  SYS --> DATA["4. Слой данных и обмена"]

  UI --> UI1["Просмотр снимка (Canvas 2D)"]
  UI --> UI2["Панель точек и наблюдений"]
  UI --> UI3["Панель диагностики"]
  UI --> UI4["3D-сцена"]
  UI --> UI5["Диалог экспорта"]

  APP --> APP1["ImportService — импорт и валидация"]
  APP --> APP2["ProjectStore — доменная модель"]
  APP --> APP3["CompilationService — запуск и сборка результата"]
  APP --> APP4["RevisionManager — ревизии и откат"]
  APP --> APP5["CoverageService — карта покрытия"]

  CV --> CV1["Calibration — калибровка камеры"]
  CV --> CV2["Triangulation — триангуляция точек"]
  CV --> CV3["PnP + RANSAC — позы камер"]
  CV --> CV4["ReprojectionError — оценка качества"]

  DATA --> DATA1["ProjectFile — JSON-файл проекта"]
  DATA --> DATA2["Exporter — COLMAP, 3ds Max, Collada, Blender, JSON"]
  DATA --> DATA3["Log / Diagnostics"]
```

**Ответственности подсистем**

| Подсистема | Ответственность | Требования |
|------------|-----------------|------------|
| UI-слой | Отображение снимков, разметка, диагностика, 3D-сцена, диалоги | FR-02, FR-05, FR-09, FR-10 |
| Прикладной слой | Импорт, модель проекта, оркестрация компиляции, ревизии, покрытие | FR-01, FR-03, FR-06, FR-13 |
| CV-ядро (C++) | Калибровка, триангуляция, PnP + RANSAC, оценка ошибки | FR-04, FR-07, NFR-01, NFR-02 |
| Слой данных | Сохранение/открытие JSON-проекта, экспорт, журнал | FR-11, FR-12 |

---

## 3. Технологический стек

| Слой | Технология | Назначение |
|------|-----------|------------|
| UI | Electron 44 + HTML/CSS/JS (ES2020), Canvas 2D | Оконное приложение, рендер снимков и 3D-сцены |
| Прикладной слой | Node.js (CommonJS), vanilla JS | Доменная модель, оркестрация, IPC |
| CV-ядро | C++17 + OpenCV 4.x | Калибровка, `solvePnPRansac`, триангуляция, ошибка репроекции |
| Сборка ядра | CMake + MSVC (Windows), MinGW (portable) | Сборка `cvcore` |
| Межслойный обмен | JSON over stdin/stdout (line-delimited) | Контракт JS ↔ C++ |
| Хранение | JSON-файл проекта (Node `fs`) | Один файл на проект (FR-12) |
| Экспорт | JS-сериализаторы | COLMAP, 3ds Max XML, Collada, Blender `.py`, JSON |
| Тесты | GoogleTest (C++), Vitest/Jest (JS), интеграционные | ЛР3 |
| VCS | Git (репозиторий курса) | История по ЛР1–ЛР3 |

---

## 4. UML-диаграммы

### 4.1. Диаграмма вариантов использования (use case)

```mermaid
flowchart LR
  ACT(("Фотограмметрист"))

  UC1["Импорт папки снимков"]
  UC2["Разметка опорных точек"]
  UC3["Компиляция раскладки"]
  UC4["Просмотр диагностики"]
  UC5["Просмотр 3D-сцены"]
  UC6["Экспорт сцены"]
  UC7["Сохранение / открытие проекта"]

  UC1a["Валидация формата и разрешения"]
  UC3a["Триангуляция и PnP + RANSAC"]
  UC6a["Выбор формата выгрузки"]

  ACT --> UC1
  ACT --> UC2
  ACT --> UC3
  ACT --> UC4
  ACT --> UC5
  ACT --> UC6
  ACT --> UC7

  UC1 -. include .-> UC1a
  UC3 -. include .-> UC3a
  UC6 -. include .-> UC6a
```

### 4.2. Диаграмма активности — основной сценарий

```mermaid
flowchart TD
  S([Начало]) --> A["Пользователь загружает папку снимков"]
  A --> B["Валидация: формат, разрешение, EXIF"]
  B --> C{"Есть пригодные снимки?"}
  C -- Нет --> C1["Показать список непригодных с причиной"]
  C1 --> E([Конец])
  C -- Да --> D["Разметка опорных точек на снимках"]
  D --> F["Компиляция: триангуляция + PnP + RANSAC (CV-ядро)"]
  F --> G{"Все камеры решены и ошибка < 2 px?"}
  G -- Нет --> H["Диагностика: причины, подсказки"]
  H --> D
  G -- Да --> I["Просмотр 3D-сцены"]
  I --> J["Экспорт в COLMAP / 3ds Max / Collada / Blender"]
  J --> E
```

---

## 5. ER-диаграмма (модель данных)

Модель отражает состояние проекта, которое сохраняется в JSON-файл (FR-12).

```mermaid
erDiagram
  PROJECT ||--o{ PHOTO : contains
  PROJECT ||--o{ CONTROL_POINT : defines
  PROJECT ||--o{ CONSTRAINT : has
  PROJECT ||--o{ REVISION : tracks
  PHOTO ||--o{ OBSERVATION : has
  CONTROL_POINT ||--o{ OBSERVATION : observed_in
  REVISION ||--o{ CAMERA_POSE : contains
  PHOTO ||--o{ CAMERA_POSE : posed_as

  PROJECT {
    string id PK
    string name
    int format_version
    int current_revision
    datetime created_at
  }
  PHOTO {
    string id PK
    string project_id FK
    string filename
    int width
    int height
    double focal_mm
    string status
    string exif_json
  }
  CONTROL_POINT {
    string id PK
    string project_id FK
    int number
    boolean is_reference
    double x3d
    double y3d
    double z3d
  }
  OBSERVATION {
    string id PK
    string point_id FK
    string photo_id FK
    double x_px
    double y_px
    boolean is_manual
  }
  CAMERA_POSE {
    string id PK
    string photo_id FK
    string revision_id FK
    double qx
    double qy
    double qz
    double qw
    double tx
    double ty
    double tz
    boolean solved
    double reproj_error
    string reason
  }
  CONSTRAINT {
    string id PK
    string project_id FK
    string type
    string point_a
    string point_b
    double value
  }
  REVISION {
    string id PK
    string project_id FK
    datetime created_at
    int solved_count
    string note
  }
```

**Связи (легенда):** `PROJECT` — корень проекта; `PHOTO` — снимок (FR-01);
`CONTROL_POINT` — опорная 3D-точка (FR-02, FR-04); `OBSERVATION` — наблюдение точки на
снимке (FR-02); `CAMERA_POSE` — поза камеры в рамках ревизии (FR-04, FR-06);
`CONSTRAINT` — известное расстояние/координата для масштаба (FR-07);
`REVISION` — версия расчёта для отката (FR-06).

---

## 6. Описание программных интерфейсов (контракты)

### 6.1. Прикладной JS-API (границы модулей)

```js
// ProjectStore — доменная модель
ProjectStore.create(): Project
ProjectStore.addPhoto(project, photoMeta): Photo
ProjectStore.addPoint(project, number): ControlPoint
ProjectStore.addObservation(project, pointId, photoId, xPx, yPx): Observation
ProjectStore.removePoint(project, pointId): void

// ImportService — импорт и валидация (FR-01)
ImportService.importFolder(dirPath): Promise<{ photos: PhotoMeta[], rejected: RejectInfo[] }>

// CompilationService — оркестрация компиляции (FR-04, FR-06)
CompilationService.compile(project, options): Promise<CompileResult>

// CoverageService — карта покрытия (FR-13)
CoverageService.compute(project, poses): CoverageGrid

// Exporter — выгрузка (FR-11)
Exporter.export(project, poses, format): { text: string, filename: string, excluded: string[] }
```

### 6.2. Контракт JS ↔ CV-ядро (sidecar, JSON over stdio)

Вызов: Electron спавнит процесс `cvcore.exe`, пишет одну строку JSON в `stdin`, читает одну
строку JSON из `stdout`.

**Запрос `compile`:**

```json
{
  "cmd": "compile",
  "config": { "ransac_threshold_px": 2.0, "min_inliers": 6, "fix_aspect": true },
  "photos": [
    { "photo_id": "ph_1", "width": 4000, "height": 3000, "focal_mm": 35.0, "exif_known": true },
    { "photo_id": "ph_2", "width": 4000, "height": 3000, "focal_mm": 35.0, "exif_known": true }
  ],
  "points": [
    { "point_id": "pt_1", "is_reference": false,
      "observations": [
        { "photo_id": "ph_1", "x": 1012.0, "y": 808.0 },
        { "photo_id": "ph_2", "x": 995.0, "y": 790.0 }
      ] }
  ],
  "constraints": [
    { "type": "distance", "point_a": "pt_1", "point_b": "pt_2", "value_m": 1.5 }
  ]
}
```

**Ответ:**

```json
{
  "status": "ok",
  "poses": [
    { "photo_id": "ph_1", "solved": true,
      "rotation": [0.0, 0.0, 0.0, 1.0], "translation": [0.0, 0.0, 2.5],
      "inliers": 12, "reproj_error_px": 0.83 }
  ],
  "points3d": [
    { "point_id": "pt_1", "x": 0.12, "y": -0.05, "z": 0.44 }
  ],
  "unsolved": [
    { "photo_id": "ph_7", "reason": "insufficient_shared_points", "suggest": "add 2 points shared with solved photos" }
  ],
  "stats": { "solved": 1, "total": 2, "elapsed_ms": 42 }
}
```

**Ошибки:** `{ "status": "error", "code": "DEGENERATE_POINTS", "message": "..." }`.
Коды: `INVALID_REQUEST`, `DEGENERATE_POINTS`, `NOT_ENOUGH_OBSERVATIONS`, `CALIBRATION_FAILED`.

### 6.3. Формат файла проекта (FR-12)

```json
{
  "format_version": 1,
  "project": { "id": "prj_1", "name": "Объект", "current_revision": 3 },
  "photos": [ { "id": "ph_1", "filename": "IMG_0001.jpg", "width": 4000, "height": 3000,
                "focal_mm": 35.0, "status": "ok", "exif": {} } ],
  "points": [ { "id": "pt_1", "number": 1, "is_reference": false } ],
  "observations": [ { "id": "ob_1", "point_id": "pt_1", "photo_id": "ph_1", "x": 1012, "y": 808 } ],
  "constraints": [],
  "revisions": [ { "id": "rev_3", "created_at": "2026-01-05T10:00:00Z", "solved_count": 11,
                   "poses": [ { "photo_id": "ph_1", "solved": true, "rotation": [0,0,0,1],
                                "translation": [0,0,2.5], "reproj_error_px": 0.83 } ] } ],
  "log": []
}
```

### 6.4. Форматы экспорта (FR-11)

| Формат | Файл | Содержимое |
|--------|------|-----------|
| COLMAP | `images.txt`, `points3D.txt` | позы (кватернион + перенос) и 3D-точки с треками |
| 3ds Max | `scene.xml` | камеры (позиция/цель) и точки |
| Collada | `layout.dae` | библиотека камер и узлы точек |
| Blender | `layout.py` | скрипт создания камер и точек |
| JSON | `layout.json` | позы, наблюдения, исключённые снимки |

---

## 7. Архитектурные решения (ADR)

### ADR-001: Модульный многослойный монолит с выделенным CV-ядром

**Статус:** Принято
**Контекст.** Нужна архитектура, которую можно реализовать силами одного студента и при
этом где бизнес-логика, интерфейс и тяжёлая геометрия не перемешаны. Требования:
FR-04 (совместное решение триангуляции и поз), NFR-01 (200 снимков ≤ 60 с), NFR-02
(медианная ошибка ≤ 1,5 px).
**Рассмотренные альтернативы:**
1. Микросервисы (UI / сервис компиляции / сервис экспорта) — избыточно для десктопного MVP.
2. Чистый клиентский монолит (всё в JS) — просто, но геометрия на JS медленная и рискованная.
3. Модульный многослойный монолит с выделенным CV-ядром — слои с чёткими контрактами.
**Принятое решение.** Модульный многослойный монолит: UI (Electron), прикладной слой (JS),
CV-ядро (C++/OpenCV) как отдельный процесс, слой данных (JSON). Микросервисы отклонены
как преждевременные; чистый JS отклонён из-за производительности и точности геометрии.
**Последствия.**
- Упрощается: тестирование слоёв по отдельности, замена CV-ядра без правки UI.
- Усложняется: появляется IPC и сериализация JSON.
- Риски: рассинхронизация контракта JS↔C++ — снижается версионированием схемы.
**Роль агента.** Агент сгенерировал три варианта стиля и сравнил их по сложности и
производительности. Студент отклонил микросервисы и настоял на выделении CV-ядра в
отдельный слой, т.к. требование к точности (NFR-02) лучше закрывается OpenCV.

### ADR-002: CV-ядро на C++/OpenCV как sidecar-процесс с JSON-контрактом

**Статус:** Принято
**Контекст.** Геометрия (калибровка, триангуляция, `solvePnPRansac`) должна быть точной и
быстрой. Требования: FR-04, NFR-01, NFR-02. Основной UI уже на Electron/JS.
**Рассмотренные альтернативы:**
1. Нативный Node-addon (N-API) поверх OpenCV — быстрый in-process вызов, но сложная сборка
   под конкретную версию Electron (ABI), хрупко.
2. Python-backend (FastAPI + OpenCV) — удобен, но добавляет второй язык и сетевой слой.
3. C++ sidecar с JSON over stdio — язык ядра C++, изоляция процесса, простой контракт.
**Принятое решение.** C++17 + OpenCV 4.x, собранное как `cvcore`, общается с Electron через
line-delimited JSON по stdin/stdout. Нативный addon отклонён из-за ABI-хрупкости, Python —
как менее желаемый (стек уже C++ по требованию заказчика).
**Последствия.**
- Упрощается: ядро тестируется отдельно (GoogleTest), падение ядра не роняет UI.
- Усложняется: сериализация запросов/ответов, управление жизненным циклом процесса.
- Риски: расхождение версий OpenCV и формата контракта — фиксируются в lock-файле и схеме.
**Роль агента.** Агент предложил N-API-вариант как «самый производительный». Студент
отклонил его из-за сложности нативной сборки и выбрал sidecar; агент помог описать
JSON-контракт и коды ошибок.

### ADR-003: Хранение проекта в одном JSON-файле

**Статус:** Принято
**Контекст.** Проект должен сохраняться и открываться со всеми точками, наблюдениями,
ограничениями и позами. Требование FR-12 прямо говорит «проект сохраняется в один файл».
**Рассмотренные альтернативы:**
1. SQLite — мощно, транзакционно, но противоречит «один файл» и усложняет MVP.
2. `localStorage` (как в прототипе) — просто, но не переносимо и не соответствует FR-12.
3. JSON-файл на диске — один переносимый файл, читаемый, версионируемый.
**Принятое решение.** Один JSON-файл с полем `format_version`; изображения не встраиваются,
хранятся ссылки на файлы. Чтение/запись — через Node `fs` в главном процессе.
**Последствия.**
- Упрощается: переносимость, отладка (текстовый формат), соответствие FR-12.
- Усложняется: при больших проектах файл растёт — нужен контроль размера.
- Риски: повреждение файла — обрабатывается проверкой `format_version` и сообщением (FR-12).
**Роль агента.** Агент сравнил SQLite и JSON по критериям соответствия FR-12. Студент
выбрал JSON; агент предложил добавить `format_version` для совместимости.

---

## 8. Отчёт о работе с агентом

**Инструмент:** ИИ-агент (LLM) для генерации диаграмм и структуры документа.

- Промпт: «Построй структурное дерево подсистем для десктопного фотограмметрического
  приложения с ручной разметкой точек и ядром на OpenCV». → Агент предложил разбиение на
  UI / Application / CV / Data. **Скорректировано:** CV-ядро изначально шло частью
  прикладного слоя; студент выделил его в отдельный процесс (см. ADR-002).
- Промпт: «Сгенерируй Mermaid: use case, activity для основного сценария, ER по сущностям
  проекта». → Диаграммы получены как черновик. **Скорректировано:** в ER агент не отразил
  связь `REVISION → CAMERA_POSE`, критичную для отката (FR-06); связь добавлена вручную.
- Промпт: «Опиши JSON-контракт между JS и C++ ядром компиляции с кодами ошибок». → Агент
  выдал схему запроса/ответа. **Скорректировано:** добавлены поля `inliers` и
  `reproj_error_px` для диагностики (FR-05, FR-09), которых агент не предусмотрел.
- Промпт: «Проверь, что ADR следуют шаблону и ссылаются на требования ЛР1». → Агент указал
  на отсутствие раздела «Роль агента» в первом черновике; раздел добавлен.

**Вывод.** Агент ускорил генерацию диаграмм и контрактов, но пропуски (связи ER, поля
диагностики, разделы ADR) пришлось исправлять вручную. Архитектурные решения
(стиль, CV-ядро на C++, JSON-хранилище) принимались студентом с обоснованием.

---

## 9. Соответствие прототипа требованиям ЛР1

Прототип (`work/prototype/index.html` + `app.js`) — интерактивный UI с навигацией
по ключевым сценариям. По итогам ЛР3 тяжёлая геометрия выполняется реальным CV-ядром
на C++/OpenCV (`cvcore`, ADR-002), а проект сохраняется в JSON-файл (ADR-003).

| Требование | Прототип | Комментарий |
|-----------|----------|-------------|
| FR-01 Импорт папки | ✅ | Загрузка папки/файлов, проверка разрешения |
| FR-02 Разметка точек | ✅ | Режимы «Новая точка / Наблюдение», удаление |
| FR-03 Покрытие точками | ✅ | Счётчик точек по снимкам, список |
| FR-04 Компиляция | ✅ | Реальное SfM в `cvcore` (essential-пара, триангуляция, PnP+RANSAC) |
| FR-05 Нерешённые снимки | ✅ | Вкладка «Диагностика», причины из ядра |
| FR-06 Ревизии/пересчёт | ✅ | `CompileCommand`+`CommandHistory`, откат, warm-start |
| FR-09 Ошибка репроекции | ✅ | Реальная ошибка репроекции из ядра |
| FR-10 3D-сцена | ✅ | Камеры, точки, лучи, навигация |
| FR-11 Экспорт | ✅ | COLMAP/3ds Max/Collada/Blender/JSON (Strategy) |
| FR-12 Сохранение | ✅ | Единый JSON-файл (см. отклонения в `LR3_report.md`) |

**Статус на конец ЛР3:** целевая архитектура достигнута — CV-ядро на C++/OpenCV,
JSON-хранение; обоснование отклонений и текущие ограничения — в `work/LR3_report.md`.

---

## 10. Диаграмма последовательности — «Компиляция раскладки» (ЛР3)

```mermaid
sequenceDiagram
    actor U as Пользователь
    participant UI as UI (Electron Renderer)
    participant CS as CompilationService (JS)
    participant AD as CvCoreAdapter
    participant CORE as cvcore (C++/OpenCV)
    participant HIST as CommandHistory

    U->>UI: нажать «Компиляция»
    UI->>CS: runCompile()
    CS->>CS: captureState() — снимок «до»
    CS->>AD: compile(request)
    AD->>CORE: stdin — JSON {cmd:compile, photos, points, previous_poses}
    CORE->>CORE: калибровка → essential-пара → триангуляция → PnP+RANSAC
    CORE-->>AD: stdout — JSON {poses, points3d, unsolved, stats}
    AD-->>CS: результат (Promise)
    CS->>CS: applyCompileResult() — позы, 3D-точки, диагностика
    CS->>UI: renderAll()
    CS->>HIST: record(CompileCommand(prev, next))
    CS-->>U: статус «решено N из M»
    U->>UI: нажать «Откат»
    UI->>HIST: undo()
    HIST->>HIST: applyState(prev)
    HIST-->>UI: renderAll() — состояние до компиляции
```

---

## 11. Паттерны GoF и тесты (ЛР3)

| Паттерн | Где в коде | Что даёт |
|---------|-----------|----------|
| Adapter | `cvcore-client.js` (`CvCoreClient`) | Изолирует JSON-протокол sidecar-процесса от приложения |
| Strategy | `exporters.js` (`ColmapExport`, `MaxExport`, …) + `createExporter` | Форматы экспорта взаимозаменяемы, без `if/else` в вызывающем коде |
| Command | `app.js` (`CompileCommand`, `CommandHistory`) | Ревизии/откат компиляции (FR-06) единообразно |
| Factory | `createExporter(fmt)` | Централизованное создание стратегий |

**Тесты (индивидуальный объём: ≥8 модульных + ≥2 интеграционных):**

| Тип | Файл | Кол-во | Что проверяет |
|-----|------|--------|----------------|
| Модульные (C++) | `cvcore/tests/core_tests.cpp` | 8 | калибровка (focal_px / focal_mm / эвристика), триангуляция известной точки, отбраковка за камерой, quat↔R, матрица проекции, валидация позы |
| Модульные (JS) | `prototype/tests/exporters.test.js` | 5 | фабрика стратегий, ошибка на неизвестном формате, вывод COLMAP/JSON, единичный кватернион |
| Интеграционные | `cvcore/selftest.js` | 1 | контракт JS↔cvcore (ping/calibrate/compile/ошибки) |
| Интеграционные | `cvcore/tests/integration_sfm.js` | 1 | полный SfM на синтетике + warm-start |

Запуск: `npm run test` (JS), `npm run test:core` (интеграционные), `cvcore\bin\cvcore_tests.exe` (C++).


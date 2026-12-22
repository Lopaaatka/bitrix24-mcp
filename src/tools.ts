import { z } from "zod";
import { callAsUser } from "./bitrix.js";
import { getPortal } from "./store.js";

export type Plan = "free" | "pro";

export type ToolContext = {
  memberId: string;
  userId: string;
};

type ToolDef = {
  name: string;
  title: string;
  description: string;
  module: string;
  plan: Plan;
  destructive?: boolean;
  inputSchema: z.ZodRawShape;
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
};

const id = z.union([z.number(), z.string()]).describe("Идентификатор");
const start = z.number().int().min(0).optional().describe("Смещение списочного метода, шаг 50");
const fields = z.record(z.string(), z.unknown()).describe("Поля элемента");
const filter = z.record(z.string(), z.unknown()).optional().describe("Фильтр Битрикс24");
const confirm = z.boolean().optional().describe("Для необратимых действий передайте true после явного согласия пользователя");

function crmTools(entity: string, entityTypeId: number, plan: Plan): ToolDef[] {
  const prefix = `crm_${entity}`;
  return [
    {
      name: `${prefix}_fields`,
      title: `Поля: ${entity}`,
      description: `Возвращает поля CRM-объекта ${entity} методом crm.item.fields.`,
      module: "crm",
      plan,
      inputSchema: {},
      run: (_args, ctx) => callAsUser(ctx.memberId, ctx.userId, "crm.item.fields", { entityTypeId }),
    },
    {
      name: `${prefix}_list`,
      title: `Список: ${entity}`,
      description: `Список элементов ${entity}. Поля в camelCase: title, stageId, assignedById, opportunity. Для следующей страницы передайте start из поля next.`,
      module: "crm",
      plan,
      inputSchema: {
        select: z.array(z.string()).optional(),
        filter,
        order: z.record(z.string(), z.string()).optional(),
        start,
      },
      run: (args, ctx) =>
        callAsUser(ctx.memberId, ctx.userId, "crm.item.list", {
          entityTypeId,
          select: args.select || ["id", "title", "stageId", "assignedById", "opportunity", "createdTime"],
          filter: args.filter,
          order: args.order,
          start: args.start || 0,
        }),
    },
    {
      name: `${prefix}_get`,
      title: `Карточка: ${entity}`,
      description: `Возвращает элемент ${entity} по идентификатору.`,
      module: "crm",
      plan,
      inputSchema: { id },
      run: (args, ctx) => callAsUser(ctx.memberId, ctx.userId, "crm.item.get", { entityTypeId, id: Number(args.id) }),
    },
    {
      name: `${prefix}_add`,
      title: `Создать: ${entity}`,
      description: `Создаёт элемент ${entity}. Передайте fields, например {"title":"Новая заявка","assignedById":1}.`,
      module: "crm",
      plan,
      inputSchema: { fields },
      run: (args, ctx) => callAsUser(ctx.memberId, ctx.userId, "crm.item.add", { entityTypeId, fields: args.fields }),
    },
    {
      name: `${prefix}_update`,
      title: `Обновить: ${entity}`,
      description: `Обновляет элемент ${entity}. Для смены стадии или статуса передайте stageId.`,
      module: "crm",
      plan,
      inputSchema: { id, fields },
      run: (args, ctx) =>
        callAsUser(ctx.memberId, ctx.userId, "crm.item.update", { entityTypeId, id: Number(args.id), fields: args.fields }),
    },
    {
      name: `${prefix}_delete`,
      title: `Удалить: ${entity}`,
      description: `Удаляет элемент ${entity}. Необратимое действие.`,
      module: "crm",
      plan,
      destructive: true,
      inputSchema: { id, confirm },
      run: (args, ctx) => callAsUser(ctx.memberId, ctx.userId, "crm.item.delete", { entityTypeId, id: Number(args.id) }),
    },
  ];
}

export function calendarMeetingParams(args: Record<string, unknown>, mode: "add" | "update"): Record<string, unknown> {
  const attendees = Array.isArray(args.attendees) ? args.attendees : undefined;
  const wantsMeeting = args.isMeeting === true || Boolean(attendees?.length) || args.host !== undefined;
  if (args.isMeeting === false && !wantsMeeting) {
    return mode === "update" ? { is_meeting: "N" } : {};
  }
  if (!wantsMeeting) return {};
  const params: Record<string, unknown> = { is_meeting: "Y" };
  if (attendees) params.attendees = attendees;
  if (args.host !== undefined) params.host = args.host;
  if (mode === "add") params.meeting = { notify: true, reinvite: false, allow_invite: false, hide_guests: false };
  return params;
}

function simple(
  name: string,
  title: string,
  description: string,
  module: string,
  plan: Plan,
  method: string,
  inputSchema: z.ZodRawShape,
  map: (args: Record<string, unknown>) => Record<string, unknown>,
  extra?: { destructive?: boolean; api?: "classic" | "v3" },
): ToolDef {
  return {
    name,
    title,
    description,
    module,
    plan,
    destructive: extra?.destructive,
    inputSchema,
    run: (args, ctx) => callAsUser(ctx.memberId, ctx.userId, method, map(args), extra?.api || "classic"),
  };
}

export const TOOLS: ToolDef[] = [
  {
    name: "portal_whoami",
    title: "Кто я",
    description: "Возвращает текущего пользователя Битрикс24, от имени которого работает подключение.",
    module: "users",
    plan: "free",
    inputSchema: {},
    run: (_args, ctx) => callAsUser(ctx.memberId, ctx.userId, "user.current"),
  },
  ...crmTools("lead", 1, "free"),
  ...crmTools("deal", 2, "free"),
  ...crmTools("contact", 3, "free"),
  ...crmTools("company", 4, "free"),
  simple(
    "crm_funnel_list",
    "Воронки сделок",
    "Список воронок сделок. entityTypeId сделки равен 2.",
    "crm",
    "free",
    "crm.category.list",
    { entityTypeId: z.number().optional() },
    (args) => ({ entityTypeId: args.entityTypeId || 2 }),
  ),
  simple(
    "crm_stage_list",
    "Стадии CRM",
    "Справочник стадий. Для лидов ENTITY_ID=STATUS, для сделок основной воронки DEAL_STAGE, для других воронок DEAL_STAGE_{id}.",
    "crm",
    "free",
    "crm.status.list",
    { entityId: z.string().optional().describe("Например STATUS или DEAL_STAGE") },
    (args) => ({ filter: args.entityId ? { ENTITY_ID: args.entityId } : {} }),
  ),
  {
    name: "task_list",
    title: "Список задач",
    description: "Список задач текущего пользователя. Фильтр в верхнем регистре: RESPONSIBLE_ID, DEADLINE, REAL_STATUS, TITLE.",
    module: "tasks",
    plan: "free",
    inputSchema: {
      filter,
      select: z.array(z.string()).optional(),
      start,
    },
    run: (args, ctx) =>
      callAsUser(ctx.memberId, ctx.userId, "tasks.task.list", {
        filter: args.filter,
        select: args.select || ["ID", "TITLE", "STATUS", "DEADLINE", "RESPONSIBLE_ID", "CREATED_BY", "PRIORITY"],
        start: args.start || 0,
      }),
  },
  simple("task_get", "Карточка задачи", "Возвращает задачу по ID.", "tasks", "free", "tasks.task.get", { taskId: id }, (args) => ({
    taskId: args.taskId,
  })),
  simple(
    "task_add",
    "Создать задачу",
    "Создаёт задачу. Обязательны TITLE и RESPONSIBLE_ID.",
    "tasks",
    "free",
    "tasks.task.add",
    { fields },
    (args) => ({ fields: args.fields }),
  ),
  simple(
    "task_update",
    "Обновить задачу",
    "Обновляет задачу: название, срок, исполнителя, приоритет, описание.",
    "tasks",
    "free",
    "tasks.task.update",
    { taskId: id, fields },
    (args) => ({ taskId: args.taskId, fields: args.fields }),
  ),
  simple(
    "task_complete",
    "Завершить задачу",
    "Переводит задачу в статус завершена.",
    "tasks",
    "free",
    "tasks.task.complete",
    { taskId: id },
    (args) => ({ taskId: args.taskId }),
  ),
  simple(
    "task_start",
    "Начать задачу",
    "Переводит задачу в статус выполняется.",
    "tasks",
    "free",
    "tasks.task.start",
    { taskId: id },
    (args) => ({ taskId: args.taskId }),
  ),
  simple(
    "task_delete",
    "Удалить задачу",
    "Удаляет задачу. Необратимое действие.",
    "tasks",
    "free",
    "tasks.task.delete",
    { taskId: id, confirm },
    (args) => ({ taskId: args.taskId }),
    { destructive: true },
  ),
  simple(
    "user_search",
    "Найти сотрудников",
    "Ищет сотрудников. Доступны имя, должность и отдел без личных контактов.",
    "users",
    "free",
    "user.get",
    { filter: filter, start },
    (args) => ({ FILTER: args.filter || {}, start: args.start || 0 }),
  ),
  simple("user_get", "Карточка сотрудника", "Возвращает сотрудника по ID без личных контактов.", "users", "free", "user.get", { id }, (args) => ({
    ID: args.id,
  })),

  ...crmTools("quote", 7, "pro"),
  ...crmTools("invoice", 31, "pro"),
  simple("crm_type_list", "Смарт-процессы", "Список типов смарт-процессов и их entityTypeId.", "crm", "pro", "crm.type.list", {}, () => ({})),
  {
    name: "crm_smart_item_list",
    title: "Элементы смарт-процесса",
    description: "Список элементов смарт-процесса. entityTypeId берите из crm_type_list.",
    module: "crm",
    plan: "pro",
    inputSchema: { entityTypeId: z.number(), filter, select: z.array(z.string()).optional(), start },
    run: (args, ctx) =>
      callAsUser(ctx.memberId, ctx.userId, "crm.item.list", {
        entityTypeId: args.entityTypeId,
        filter: args.filter,
        select: args.select || ["id", "title", "stageId", "assignedById"],
        start: args.start || 0,
      }),
  },
  {
    name: "crm_smart_item_get",
    title: "Элемент смарт-процесса",
    description: "Карточка элемента смарт-процесса.",
    module: "crm",
    plan: "pro",
    inputSchema: { entityTypeId: z.number(), id },
    run: (args, ctx) => callAsUser(ctx.memberId, ctx.userId, "crm.item.get", { entityTypeId: args.entityTypeId, id: Number(args.id) }),
  },
  {
    name: "crm_smart_item_add",
    title: "Создать элемент смарт-процесса",
    description: "Создаёт элемент смарт-процесса.",
    module: "crm",
    plan: "pro",
    inputSchema: { entityTypeId: z.number(), fields },
    run: (args, ctx) => callAsUser(ctx.memberId, ctx.userId, "crm.item.add", { entityTypeId: args.entityTypeId, fields: args.fields }),
  },
  {
    name: "crm_smart_item_update",
    title: "Обновить элемент смарт-процесса",
    description: "Обновляет элемент смарт-процесса.",
    module: "crm",
    plan: "pro",
    inputSchema: { entityTypeId: z.number(), id, fields },
    run: (args, ctx) =>
      callAsUser(ctx.memberId, ctx.userId, "crm.item.update", {
        entityTypeId: args.entityTypeId,
        id: Number(args.id),
        fields: args.fields,
      }),
  },
  {
    name: "crm_smart_item_delete",
    title: "Удалить элемент смарт-процесса",
    description: "Удаляет элемент смарт-процесса. Необратимое действие.",
    module: "crm",
    plan: "pro",
    destructive: true,
    inputSchema: { entityTypeId: z.number(), id, confirm },
    run: (args, ctx) => callAsUser(ctx.memberId, ctx.userId, "crm.item.delete", { entityTypeId: args.entityTypeId, id: Number(args.id) }),
  },
  simple(
    "crm_requisite_list",
    "Реквизиты",
    "Список реквизитов. ENTITY_TYPE_ID: 3 контакт, 4 компания.",
    "crm",
    "pro",
    "crm.requisite.list",
    { filter, start },
    (args) => ({ filter: args.filter, start: args.start || 0 }),
  ),
  simple("crm_requisite_add", "Создать реквизит", "Создаёт реквизит контакта или компании.", "crm", "pro", "crm.requisite.add", { fields }, (args) => ({
    fields: args.fields,
  })),
  simple(
    "crm_requisite_update",
    "Обновить реквизит",
    "Обновляет реквизит.",
    "crm",
    "pro",
    "crm.requisite.update",
    { id, fields },
    (args) => ({ id: args.id, fields: args.fields }),
  ),
  simple(
    "crm_requisite_delete",
    "Удалить реквизит",
    "Удаляет реквизит.",
    "crm",
    "pro",
    "crm.requisite.delete",
    { id, confirm },
    (args) => ({ id: args.id }),
    { destructive: true },
  ),
  simple(
    "crm_bankdetail_list",
    "Банковские реквизиты",
    "Список банковских реквизитов.",
    "crm",
    "pro",
    "crm.requisite.bankdetail.list",
    { filter, start },
    (args) => ({ filter: args.filter, start: args.start || 0 }),
  ),
  simple(
    "crm_address_list",
    "Адреса",
    "Список адресов реквизитов.",
    "crm",
    "pro",
    "crm.address.list",
    { filter, start },
    (args) => ({ filter: args.filter, start: args.start || 0 }),
  ),
  simple(
    "crm_timeline_comment_list",
    "Комментарии таймлайна",
    "Комментарии таймлайна CRM. filter обычно содержит ENTITY_ID и ENTITY_TYPE: lead, deal, contact, company.",
    "crm",
    "pro",
    "crm.timeline.comment.list",
    { filter },
    (args) => ({ filter: args.filter }),
  ),
  simple(
    "crm_timeline_comment_add",
    "Добавить комментарий",
    "Добавляет комментарий в таймлайн. fields: ENTITY_ID, ENTITY_TYPE, COMMENT.",
    "crm",
    "pro",
    "crm.timeline.comment.add",
    { fields },
    (args) => ({ fields: args.fields }),
  ),
  simple(
    "crm_timeline_comment_update",
    "Изменить комментарий",
    "Обновляет комментарий таймлайна.",
    "crm",
    "pro",
    "crm.timeline.comment.update",
    { id, fields },
    (args) => ({ id: args.id, fields: args.fields }),
  ),
  simple(
    "crm_timeline_comment_delete",
    "Удалить комментарий",
    "Удаляет комментарий таймлайна.",
    "crm",
    "pro",
    "crm.timeline.comment.delete",
    { id, confirm },
    (args) => ({ id: args.id }),
    { destructive: true },
  ),
  simple(
    "crm_activity_list",
    "Дела CRM",
    "Список дел CRM: звонки, встречи, письма, задачи.",
    "crm",
    "pro",
    "crm.activity.list",
    { filter, select: z.array(z.string()).optional(), start },
    (args) => ({ filter: args.filter, select: args.select, start: args.start || 0 }),
  ),
  simple("crm_activity_add", "Создать дело CRM", "Создаёт дело CRM.", "crm", "pro", "crm.activity.add", { fields }, (args) => ({
    fields: args.fields,
  })),
  simple(
    "crm_activity_update",
    "Обновить дело CRM",
    "Обновляет дело CRM.",
    "crm",
    "pro",
    "crm.activity.update",
    { id, fields },
    (args) => ({ id: args.id, fields: args.fields }),
  ),
  simple(
    "crm_productrow_list",
    "Товарные позиции",
    "Товарные позиции элемента CRM. ownerType: L лид, D сделка, Q предложение, SI счёт. ownerId — ID элемента.",
    "crm",
    "pro",
    "crm.item.productrow.list",
    {
      ownerType: z.string().describe("L, D, Q, SI или T и hex-код смарт-процесса"),
      ownerId: id,
      start,
    },
    (args) => ({ filter: { "=ownerType": args.ownerType, "=ownerId": Number(args.ownerId) }, start: args.start || 0 }),
  ),

  simple(
    "department_list",
    "Структура компании",
    "Список подразделений компании.",
    "org",
    "pro",
    "department.get",
    { start },
    (args) => ({ start: args.start || 0 }),
  ),
  simple(
    "humanresources_node_list",
    "Структура REST 3.0",
    "Отделы или команды. type: DEPARTMENT или TEAM.",
    "org",
    "pro",
    "humanresources.node.list",
    { type: z.enum(["DEPARTMENT", "TEAM"]).optional() },
    (args) => ({
      type: args.type || "DEPARTMENT",
      select: ["id", "name", "type", "parentId", "userCount"],
      pagination: { limit: 50 },
    }),
    { api: "v3" },
  ),

  simple(
    "calendar_event_list",
    "События календаря",
    "События календаря. type: user, group или company_calendar. Для компании ownerId=0.",
    "calendar",
    "pro",
    "calendar.event.get",
    {
      type: z.enum(["user", "group", "company_calendar"]),
      ownerId: z.number(),
      from: z.string().optional(),
      to: z.string().optional(),
    },
    (args) => ({ type: args.type, ownerId: args.ownerId, from: args.from, to: args.to }),
  ),
  simple(
    "calendar_event_add",
    "Создать событие",
    "Создаёт событие календаря. Если section неизвестен, метод сам подберёт календарь. Участники передаются в attendees как ID сотрудников. Если передан attendees или host, событие создаётся как встреча: Битрикс24 принимает участников только при флаге встречи. Обычное событие без участников флаг встречи не включает.",
    "calendar",
    "pro",
    "calendar.event.add",
    {
      type: z.enum(["user", "group", "company_calendar"]),
      ownerId: z.number(),
      name: z.string(),
      from: z.string(),
      to: z.string(),
      description: z.string().optional(),
      attendees: z.array(z.number()).optional().describe("ID участников встречи. Если список передан, событие создаётся как встреча."),
      isMeeting: z.boolean().optional().describe("Создать встречу. Включается сама, если переданы attendees или host."),
      host: z.number().optional().describe("ID организатора встречи. Если не указан, организатором будет текущий пользователь."),
      location: z.string().optional().describe("Место встречи"),
    },
    (args) => ({
      type: args.type,
      ownerId: args.ownerId,
      name: args.name,
      from: args.from,
      to: args.to,
      description: args.description,
      location: args.location,
      auto_detect_section: "Y",
      ...calendarMeetingParams(args, "add"),
    }),
  ),
  simple(
    "calendar_event_update",
    "Обновить событие",
    "Обновляет событие календаря. Чтобы изменить участников, передайте attendees: событие станет встречей. Если включить isMeeting и не передать attendees, Битрикс24 очистит список участников. isMeeting=false снимает признак встречи.",
    "calendar",
    "pro",
    "calendar.event.update",
    {
      id,
      type: z.enum(["user", "group", "company_calendar"]),
      ownerId: z.number(),
      name: z.string().optional(),
      from: z.string().optional(),
      to: z.string().optional(),
      description: z.string().optional(),
      attendees: z.array(z.number()).optional().describe("Новый список ID участников. Передавайте полный список."),
      isMeeting: z.boolean().optional().describe("true — сделать встречей, false — снять признак встречи."),
      host: z.number().optional().describe("ID организатора встречи"),
      location: z.string().optional(),
    },
    (args) => ({
      id: args.id,
      type: args.type,
      ownerId: args.ownerId,
      name: args.name,
      from: args.from,
      to: args.to,
      description: args.description,
      location: args.location,
      ...calendarMeetingParams(args, "update"),
    }),
  ),
  simple(
    "calendar_event_delete",
    "Удалить событие",
    "Удаляет событие календаря.",
    "calendar",
    "pro",
    "calendar.event.delete",
    { id, confirm },
    (args) => ({ id: args.id }),
    { destructive: true },
  ),

  simple(
    "catalog_catalog_list",
    "Каталоги",
    "Список торговых каталогов. Метод доступен администратору. iblockId из ответа нужен для списка товаров.",
    "catalog",
    "pro",
    "catalog.catalog.list",
    {},
    () => ({}),
  ),
  simple(
    "catalog_product_list",
    "Товары",
    "Список товаров торгового каталога. filter.iblockId обязателен. select должен содержать id и iblockId.",
    "catalog",
    "pro",
    "catalog.product.list",
    { iblockId: z.number(), filter, select: z.array(z.string()).optional(), start },
    (args) => ({
      filter: { iblockId: args.iblockId, ...((args.filter as Record<string, unknown>) || {}) },
      select: args.select || ["id", "iblockId", "name", "quantity"],
      start: args.start || 0,
    }),
  ),
  simple("catalog_product_get", "Карточка товара", "Возвращает товар каталога.", "catalog", "pro", "catalog.product.get", { id }, (args) => ({ id: args.id })),
  simple(
    "catalog_section_list",
    "Разделы каталога",
    "Список разделов каталога.",
    "catalog",
    "pro",
    "catalog.section.list",
    { filter, start },
    (args) => ({ filter: args.filter, start: args.start || 0 }),
  ),
  simple(
    "catalog_store_list",
    "Склады",
    "Список складов.",
    "catalog",
    "pro",
    "catalog.store.list",
    { filter, start },
    (args) => ({ filter: args.filter, start: args.start || 0 }),
  ),
  simple(
    "catalog_price_list",
    "Цены",
    "Список цен товаров.",
    "catalog",
    "pro",
    "catalog.price.list",
    { filter, start },
    (args) => ({ filter: args.filter, start: args.start || 0 }),
  ),

  simple("disk_storage_list", "Хранилища Диска", "Список хранилищ Диска.", "disk", "pro", "disk.storage.getlist", {}, () => ({})),
  simple(
    "disk_folder_children",
    "Содержимое папки",
    "Файлы и папки внутри папки Диска.",
    "disk",
    "pro",
    "disk.folder.getchildren",
    { id },
    (args) => ({ id: args.id }),
  ),
  simple("disk_file_get", "Файл Диска", "Метаданные файла Диска.", "disk", "pro", "disk.file.get", { id }, (args) => ({ id: args.id })),

  simple("chat_recent", "Недавние чаты", "Список недавних чатов пользователя.", "im", "pro", "im.recent.list", {}, () => ({})),
  simple(
    "chat_messages",
    "Сообщения чата",
    "История сообщений диалога. DIALOG_ID: chat123 или ID пользователя.",
    "im",
    "pro",
    "im.dialog.messages.get",
    { dialogId: z.string(), limit: z.number().optional() },
    (args) => ({ DIALOG_ID: args.dialogId, LIMIT: args.limit || 20 }),
  ),
  simple(
    "chat_message_send",
    "Отправить сообщение",
    "Отправляет сообщение в чат от имени текущего пользователя.",
    "im",
    "pro",
    "im.message.add",
    { dialogId: z.string(), message: z.string() },
    (args) => ({ DIALOG_ID: args.dialogId, MESSAGE: args.message }),
  ),

  simple(
    "bizproc_template_list",
    "Шаблоны бизнес-процессов",
    "Список шаблонов бизнес-процессов.",
    "bizproc",
    "pro",
    "bizproc.workflow.template.list",
    { select: z.array(z.string()).optional() },
    (args) => ({ select: args.select || ["ID", "NAME", "DOCUMENT_TYPE"] }),
  ),
  simple(
    "bizproc_start",
    "Запустить бизнес-процесс",
    "Запускает бизнес-процесс по шаблону.",
    "bizproc",
    "pro",
    "bizproc.workflow.start",
    { templateId: id, documentId: z.array(z.string()), parameters: z.record(z.string(), z.unknown()).optional() },
    (args) => ({ TEMPLATE_ID: args.templateId, DOCUMENT_ID: args.documentId, PARAMETERS: args.parameters || {} }),
  ),
  simple("bizproc_task_list", "Задания бизнес-процессов", "Список заданий бизнес-процессов текущего пользователя.", "bizproc", "pro", "bizproc.task.list", { filter }, (args) => ({
    filter: args.filter,
  })),

  simple(
    "telephony_statistic",
    "Статистика звонков",
    "Статистика звонков телефонии.",
    "telephony",
    "pro",
    "voximplant.statistic.get",
    { filter, start },
    (args) => ({ FILTER: args.filter, start: args.start || 0 }),
  ),
  simple(
    "mail_message_list",
    "Письма",
    "Список писем почты REST 3.0.",
    "mail",
    "pro",
    "mail.message.list",
    {
      searchQuery: z.string().optional(),
      mailboxId: z.number().optional(),
      isSeen: z.boolean().optional(),
    },
    (args) => ({ searchQuery: args.searchQuery, mailboxId: args.mailboxId, isSeen: args.isSeen, pagination: { limit: 25 } }),
    { api: "v3" },
  ),
  simple("mail_mailbox_list", "Почтовые ящики", "Список почтовых ящиков пользователя.", "mail", "pro", "mail.mailbox.list", {}, () => ({}), { api: "v3" }),

];

TOOLS.push(
  simple(
    "openlines_crm_chat",
    "Чаты открытых линий",
    "Чаты открытых линий, связанные с объектом CRM.",
    "openlines",
    "pro",
    "imopenlines.crm.chat.get",
    { crmEntityType: z.string(), crmEntity: id },
    (args) => ({ CRM_ENTITY_TYPE: args.crmEntityType, CRM_ENTITY: args.crmEntity }),
  ),
  simple(
    "livefeed_post_list",
    "Лента новостей",
    "Сообщения живой ленты.",
    "log",
    "pro",
    "log.blogpost.get",
    { postId: id.optional() },
    (args) => (args.postId ? { POST_ID: args.postId } : {}),
  ),
  simple(
    "livefeed_post_add",
    "Опубликовать в ленте",
    "Публикует сообщение в живой ленте. POST_TITLE и POST_MESSAGE.",
    "log",
    "pro",
    "log.blogpost.add",
    { title: z.string().optional(), message: z.string(), dest: z.array(z.string()).optional() },
    (args) => ({ POST_TITLE: args.title, POST_MESSAGE: args.message, DEST: args.dest || ["UA"] }),
  ),
  simple("timeman_status", "Статус рабочего дня", "Текущий статус учёта рабочего времени.", "timeman", "pro", "timeman.status", {}, () => ({})),
  simple("timeman_open", "Начать рабочий день", "Открывает рабочий день.", "timeman", "pro", "timeman.open", {}, () => ({})),
  simple("timeman_close", "Завершить рабочий день", "Закрывает рабочий день.", "timeman", "pro", "timeman.close", {}, () => ({})),
  simple(
    "document_template_list",
    "Шаблоны документов",
    "Список шаблонов генератора документов.",
    "documents",
    "pro",
    "documentgenerator.template.list",
    {},
    () => ({}),
  ),
  simple(
    "lists_list",
    "Универсальные списки",
    "Список универсальных списков. IBLOCK_TYPE_ID обычно lists.",
    "lists",
    "pro",
    "lists.get",
    { iblockTypeId: z.string().optional() },
    (args) => ({ IBLOCK_TYPE_ID: args.iblockTypeId || "lists" }),
  ),
  simple(
    "lists_element_list",
    "Элементы списка",
    "Элементы универсального списка.",
    "lists",
    "pro",
    "lists.element.get",
    { iblockTypeId: z.string().optional(), iblockId: id, filter },
    (args) => ({ IBLOCK_TYPE_ID: args.iblockTypeId || "lists", IBLOCK_ID: args.iblockId, FILTER: args.filter }),
  ),
  simple("sale_order_list", "Заказы", "Список заказов интернет-магазина.", "sale", "pro", "sale.order.list", { filter, start }, (args) => ({
    filter: args.filter,
    start: args.start || 0,
  })),
  simple("landing_site_list", "Сайты", "Список сайтов.", "landing", "pro", "landing.site.getList", { scope: z.string().optional() }, (args) => ({
    scope: args.scope,
  })),
  simple(
    "note_collection_list",
    "Базы знаний",
    "Список баз знаний 2.0.",
    "note",
    "pro",
    "note.collection.list",
    {},
    () => ({ pagination: { limit: 50 } }),
    { api: "v3" },
  ),
  simple(
    "note_document_list",
    "Документы базы знаний",
    "Документы баз знаний без текста. Текст читайте методом note.document.get через note_document_get.",
    "note",
    "pro",
    "note.document.list",
    { collectionId: z.number().optional() },
    (args) => ({
      filter: args.collectionId ? [["collectionId", "=", args.collectionId]] : undefined,
      pagination: { limit: 50 },
    }),
    { api: "v3" },
  ),
  simple(
    "note_document_get",
    "Документ базы знаний",
    "Возвращает документ базы знаний вместе с текстом.",
    "note",
    "pro",
    "note.document.get",
    { id },
    (args) => ({ id: Number(args.id) }),
    { api: "v3" },
  ),
  simple("workgroup_list", "Проекты и группы", "Список рабочих групп и проектов.", "groups", "pro", "sonet_group.get", { filter }, (args) => ({
    FILTER: args.filter,
  })),
  simple(
    "booking_resource_list",
    "Ресурсы онлайн-записи",
    "Список ресурсов онлайн-записи.",
    "booking",
    "pro",
    "booking.v1.resource.list",
    {},
    () => ({}),
  ),
  simple(
    "booking_list",
    "Бронирования",
    "Список бронирований онлайн-записи.",
    "booking",
    "pro",
    "booking.v1.booking.list",
    { filter },
    (args) => ({ filter: args.filter }),
  ),
  simple(
    "crm_payment_list",
    "Оплаты сделки или счёта",
    "Оплаты сделки или счёта. entityTypeId: 2 — сделка, 31 — счёт.",
    "crm",
    "pro",
    "crm.item.payment.list",
    { entityTypeId: z.number(), entityId: id, filter },
    (args) => ({ entityTypeId: args.entityTypeId, entityId: Number(args.entityId), filter: args.filter }),
  ),
  simple(
    "salescenter_payment_url",
    "Ссылка на оплату",
    "Публичная ссылка на оплату. id берите из crm_payment_list. Метод требует скоуп salescenter.",
    "crm",
    "pro",
    "salescenter.payment.getPublicUrl",
    { id },
    (args) => ({ id: Number(args.id) }),
  ),
);

export function listAvailableTools(memberId: string): ToolDef[] {
  const portal = getPortal(memberId);
  const disabled = new Set<string>(portal ? (JSON.parse(portal.disabled_modules) as string[]) : []);
  return TOOLS.filter((tool) => !disabled.has(tool.module));
}

export async function runTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<unknown> {
  const tool = listAvailableTools(ctx.memberId).find((item) => item.name === name);
  if (!tool) {
    const known = TOOLS.find((item) => item.name === name);
    if (known) {
      throw new Error(`Инструмент ${name} отключён в настройках портала`);
    }
    throw new Error(`Инструмент ${name} недоступен`);
  }
  const portal = getPortal(ctx.memberId);
  if (tool.destructive && portal?.require_confirm !== 0 && args.confirm !== true) {
    throw new Error("Подтвердите действие: повторите вызов с confirm=true после явного согласия пользователя.");
  }
  return tool.run(args, ctx);
}

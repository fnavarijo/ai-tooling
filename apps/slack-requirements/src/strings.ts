function availableRepos(available: string[]): string {
  return available.length > 0
    ? `Repos disponibles: ${available.map((r) => `\`${r}\``).join(", ")}.`
    : "La GitHub App no tiene acceso a ningún repo todavía.";
}

/** How to start another session: a mention in a channel; in a DM, any new message. */
function startAnother(isDm: boolean): string {
  return isDm
    ? "escríbeme en un mensaje nuevo, fuera de este hilo, para empezar otro."
    : "mencióname en un mensaje nuevo para empezar otro.";
}

/** Fixed user-facing strings. Spanish only; no i18n framework (see spec, "Users and language"). */
export const strings = {
  labelDescription: "Requisito redactado desde Slack",
  genericError: "Algo falló, intenta de nuevo.",
  draftHeading: "Borrador del ticket",
  previewTruncated:
    "Vista previa recortada por su longitud; el ticket se crea con el texto completo.",
  repoLabel: "Repo",
  repoUnknown: "sin definir",
  createButton: "Crear",
  reviseButton: "Revisar",
  cancelButton: "Cancelar",
  cancelledNote: (user: string) => `Cancelado por <@${user}>.`,
  filingNote: "Creando el ticket…",
  revisePrompt: (user: string) =>
    `<@${user}> ¿Qué quieres cambiar del borrador? Respóndeme en este hilo y te muestro la versión nueva.`,
  supersededNote: (version: number) => `Reemplazado por la versión ${version}.`,
  answerRevisionFirst:
    "Antes de crear el ticket, respóndeme en este hilo qué quieres cambiar del borrador; luego le das a *Crear* en la versión nueva.",
  cancelledReply: (isDm: boolean) =>
    `Listo, cancelé el borrador. No sigo en este hilo; ${startAnother(isDm)}`,
  threadClosed: (isDm: boolean) => `Este hilo ya está cerrado; ${startAnother(isDm)}`,
  commandParent: (user: string, text: string) => `Requisito de <@${user}>: ${text}`,
  commandUsage:
    "Uso: `/requirements <qué necesitas>`. Te hago preguntas en un hilo y redacto el ticket.",
  commandCannotPost:
    "No puedo escribir en esta conversación. Invítame al canal o escríbeme por mensaje directo.",
  askRepo:
    "Antes de mostrarte el borrador: ¿en qué repo va el ticket? Respóndeme con owner/nombre.",
  askRepoAfterRefusal: (repo: string, available: string[]) =>
    `No tengo acceso a \`${repo}\`. ${availableRepos(available)} ¿En cuál de ellos va el ticket? Respóndeme con owner/nombre.`,
  repoMissingOnCreate:
    "No sé en qué repo crear el ticket. Usa *Revisar* para indicar el repo (owner/nombre) y vuelve a darle a *Crear*.",
  repoNotAllowedOnCreate: (repo: string, available: string[]) =>
    `No tengo acceso a \`${repo}\`, así que no puedo crear el ticket ahí. ${availableRepos(available)} Usa *Revisar* para cambiar el repo y vuelve a darle a *Crear*.`,
  repoNotAllowedInDraft: (repo: string, available: string[]) =>
    `No tengo acceso a \`${repo}\`. ${availableRepos(available)} Usa *Revisar* para cambiar el repo.`,
  filedNote: (user: string, url: string, number: number) =>
    `Creado por <@${user}> como <${url}|#${number}>.`,
  filedReply: (url: string, number: number, isDm: boolean) =>
    `Listo, creé el ticket <${url}|#${number}>. Cierro este hilo; ${startAnother(isDm)}`,
} as const;

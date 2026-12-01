/** Fixed user-facing strings. Spanish only; no i18n framework (see spec, "Users and language"). */
export const strings = {
  genericError: "Algo falló, intenta de nuevo.",
  draftHeading: "Borrador del ticket",
  repoLabel: "Repo",
  repoUnknown: "sin definir",
  createButton: "Crear",
  reviseButton: "Revisar",
  cancelButton: "Cancelar",
  cancelledNote: (user: string) => `Cancelado por <@${user}>.`,
  revisePrompt: (user: string) =>
    `<@${user}> ¿Qué quieres cambiar del borrador? Respóndeme en este hilo y te muestro la versión nueva.`,
  supersededNote: (version: number) => `Reemplazado por la versión ${version}.`,
  cancelledReply:
    "Listo, cancelé el borrador. No sigo en este hilo; mencióname en un mensaje nuevo para empezar otro.",
  commandParent: (user: string, text: string) => `Requisito de <@${user}>: ${text}`,
  commandUsage:
    "Uso: `/requirements <qué necesitas>`. Te hago preguntas en un hilo y redacto el ticket.",
  commandCannotPost:
    "No puedo escribir en esta conversación. Invítame al canal o escríbeme por mensaje directo.",
  askRepo:
    "Antes de mostrarte el borrador: ¿en qué repo va el ticket? Respóndeme con owner/nombre.",
  repoMissingOnCreate:
    "No sé en qué repo crear el ticket. Usa *Revisar* para indicar el repo (owner/nombre) y vuelve a darle a *Crear*.",
  filedNote: (user: string, url: string, number: number) =>
    `Creado por <@${user}> como <${url}|#${number}>.`,
  filedReply: (url: string, number: number) =>
    `Listo, creé el ticket <${url}|#${number}>. Cierro este hilo; mencióname en un mensaje nuevo para empezar otro.`,
} as const;

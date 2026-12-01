function availableRepos(available: string[]): string {
  return available.length > 0
    ? `Repos disponibles: ${available.map((r) => `\`${r}\``).join(", ")}.`
    : "La GitHub App no tiene acceso a ningún repo todavía.";
}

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
  repoMissingOnCreate:
    "No sé en qué repo crear el ticket. Usa *Revisar* para indicar el repo (owner/nombre) y vuelve a darle a *Crear*.",
  repoNotAllowedOnCreate: (repo: string, available: string[]) =>
    `No tengo acceso a \`${repo}\`, así que no puedo crear el ticket ahí. ${availableRepos(available)} Usa *Revisar* para cambiar el repo y vuelve a darle a *Crear*.`,
  repoNotAllowedInDraft: (repo: string, available: string[]) =>
    `No tengo acceso a \`${repo}\`. ${availableRepos(available)} Usa *Revisar* para cambiar el repo.`,
  filedNote: (user: string, url: string, number: number) =>
    `Creado por <@${user}> como <${url}|#${number}>.`,
  filedReply: (url: string, number: number) =>
    `Listo, creé el ticket <${url}|#${number}>. Cierro este hilo; mencióname en un mensaje nuevo para empezar otro.`,
} as const;

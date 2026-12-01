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
  cancelledReply:
    "Listo, cancelé el borrador. No sigo en este hilo; mencióname en un mensaje nuevo para empezar otro.",
} as const;

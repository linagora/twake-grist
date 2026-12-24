/** The few words of the share page, in the language of the page (English or French). */
const WORDS: Record<string, Record<string, string>> = {
  en: {
    "role.viewers": "Viewer",
    "role.editors": "Editor",
    "role.owners": "Owner",
    "signin": "Sign in to Grist in another tab, then share again from Drive.",
    "signin.open": "Open Grist",
    "unavailable": "This document cannot be shared from here.",
    "source.shared_drive": "Members of {name}, changed in the shared drive",
    "source.group": "Group {name}",
    "group.members": "{n} members",
    "group.add": "Share with a group of the organization",
    "group.role": "Role of the group",
    "group.remove": "Stop sharing with {name}",
    "group.refused": "The group could not be added.",
    "group.unavailable": "The groups cannot be read now.",
    "contacts": "Your contacts",
  },
  fr: {
    "role.viewers": "Lecteur",
    "role.editors": "Éditeur",
    "role.owners": "Propriétaire",
    "signin": "Connectez-vous à Grist dans un autre onglet, puis partagez de nouveau depuis Drive.",
    "signin.open": "Ouvrir Grist",
    "unavailable": "Ce document ne peut pas être partagé d'ici.",
    "source.shared_drive": "Membres de {name}, à changer dans le drive partagé",
    "source.group": "Groupe {name}",
    "group.members": "{n} membres",
    "group.add": "Partager avec un groupe de l'organisation",
    "group.role": "Rôle du groupe",
    "group.remove": "Ne plus partager avec {name}",
    "group.refused": "Le groupe n'a pas pu être ajouté.",
    "group.unavailable": "Les groupes ne peuvent pas être lus pour le moment.",
    "contacts": "Vos contacts",
  },
};

export const lang = () => ((typeof navigator !== "undefined" && navigator.language) || "en").split("-")[0];

export const t = (key: string) => (WORDS[lang()] ?? WORDS.en)[key] ?? WORDS.en[key] ?? key;

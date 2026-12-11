/** The few words of the share page, in the language of the page (English or French). */
const WORDS: Record<string, Record<string, string>> = {
  en: {
    "role.viewers": "Viewer",
    "role.editors": "Editor",
    "role.owners": "Owner",
    "inherited": "From the site or the workspace",
    "add": "Share with",
    "add.placeholder": "Name or e-mail",
    "link.closed": "Only the people above",
    "link.viewers": "Anyone with the link can view",
    "link.editors": "Anyone with the link can edit",
    "close": "Close",
    "error.load": "The accesses of this document cannot be read.",
    "error.change": "Grist refused the change:",
    "signin": "Sign in to Grist in another tab, then share again from Drive.",
    "signin.open": "Open Grist",
    "unavailable": "This document cannot be shared from here.",
    "source.shared_drive": "Members of {name}, changed in the shared drive",
    "source.group": "Group {name}",
    "group.members": "{n} members",
  },
  fr: {
    "role.viewers": "Lecteur",
    "role.editors": "Éditeur",
    "role.owners": "Propriétaire",
    "inherited": "Hérité du site ou de l'espace",
    "add": "Partager avec",
    "add.placeholder": "Nom ou e-mail",
    "link.closed": "Seulement les personnes ci-dessus",
    "link.viewers": "Toute personne qui a le lien peut lire",
    "link.editors": "Toute personne qui a le lien peut modifier",
    "close": "Fermer",
    "error.load": "Les accès de ce document ne peuvent pas être lus.",
    "error.change": "Grist a refusé le changement :",
    "signin": "Connectez-vous à Grist dans un autre onglet, puis partagez de nouveau depuis Drive.",
    "signin.open": "Ouvrir Grist",
    "unavailable": "Ce document ne peut pas être partagé d'ici.",
    "source.shared_drive": "Membres de {name}, à changer dans le drive partagé",
    "source.group": "Groupe {name}",
    "group.members": "{n} membres",
  },
};

export const lang = () => ((typeof navigator !== "undefined" && navigator.language) || "en").split("-")[0];

export const t = (key: string) => (WORDS[lang()] ?? WORDS.en)[key] ?? WORDS.en[key] ?? key;

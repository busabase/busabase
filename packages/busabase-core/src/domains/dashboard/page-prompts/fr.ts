import type { PagePromptCopy } from "./catalog";

export const copy: PagePromptCopy = {
  intro:
    "Copiez l'une de ces demandes pour votre agent. Elle contient l'adresse de cette page : il sait donc où travailler.",
  lead: "Suivez cette adresse pour travailler sur {what} dans {product} :",
  page: "la page « {page} »",
  things: {
    "change-request": "cette demande de modification",
    task: "cette tâche",
    "task-group": "ces tâches, demandées en une fois",
    person: "la page de ce membre",
    "personal-tasks": "mes tâches personnelles",
    asset: "ce fichier",
    agent: "cet agent",
    template: "ce modèle",
    insights: "les chiffres d'activité de cet espace",
    spaces: "les espaces dont je fais partie",
    "settings-space-instructions": "les instructions que cet espace donne aux agents",
    "settings-space-integrations": "les services externes connectés à cet espace",
    "settings-webhooks": "les webhooks de cet espace",
    "settings-people": "les membres de cet espace",
    "settings-permissions": "ce que les membres de cet espace peuvent faire et voir",
    "settings-billing": "l'offre de cet espace",
  },
  titled: {
    "change-request": "la demande de modification « {title} »",
    task: "la tâche « {title} »",
    asset: "le fichier « {title} »",
    person: "la page du membre « {title} »",
  },
  prompts: {
    home: {
      needsMe: [
        "Voir ce qui m'attend",
        "Regardez tout ce qui m'attend ici, le plus urgent d'abord. Une phrase simple pour chaque chose : ce que c'est, qui attend et pour quand. Dites-le-moi seulement, ne faites rien pour l'instant.",
      ],
      catchUp: [
        "Mettez-moi au courant",
        "Dites-moi ce qui a changé dans cet espace ces {{slot:Période|7 derniers jours|3 derniers jours,7 derniers jours,30 derniers jours}} : les quelques points importants, qui les a faits et ce qui semble anormal. Lecture seule.",
      ],
      tour: [
        "Faites-moi visiter",
        "Expliquez cet espace à quelqu'un de nouveau : à quoi il sert, les principaux dossiers et tables, et par où commencer. Lecture seule.",
      ],
      save: [
        "Enregistrer quelque chose ici",
        "Je vais vous donner un fichier, un lien ou un texte. Trouvez où il a sa place dans cet espace, dites-moi l'endroit, puis enregistrez-le.",
      ],
    },
    inbox: {
      sort: [
        "Trier ma boîte de réception",
        "Répartissez ce qui m'attend en trois groupes : à décider aujourd'hui, peut attendre, pour information. Dites pourquoi en quelques mots. Lecture seule.",
      ],
      explain: [
        "Expliquer les modifications à relire",
        "Pour chaque modification qui attend ma relecture, dites-moi simplement ce qui serait différent, qui l'a proposée et ce qui est risqué. N'en approuvez et n'en refusez aucune.",
      ],
      oneByOne: [
        "Les voir avec moi une par une",
        "Passez en revue avec moi ce qui m'attend, une chose à la fois : montrez-la, dites ce que vous feriez et attendez ma réponse avant la suivante. Ne faites que ce que je réponds.",
      ],
      broken: [
        "Trouver ce qui a échoué",
        "Regardez les automatisations qui ont échoué ou se sont arrêtées. Dites-moi ce que chacune devait faire, pourquoi elle s'est arrêtée et comment la réparer. Ne modifiez rien pour l'instant.",
      ],
    },
    "change-requests": {
      sort: [
        "Trier ce qui est ouvert",
        "Répartissez les demandes de modification ouvertes en trois groupes : à approuver sans risque, à regarder de plus près, dépassées. Une phrase simple pour chacune. N'en approuvez et n'en refusez aucune.",
      ],
      together: [
        "Les relire avec moi",
        "Passez en revue avec moi les demandes de modification ouvertes, une à la fois : ce qui serait différent, ce que vous feriez et pourquoi. Attendez ma réponse avant la suivante et ne faites que ce que je réponds.",
      ],
      stuck: [
        "Trouver ce qui est bloqué",
        "Trouvez les demandes de modification qui attendent depuis le plus longtemps ou que personne ne relit. Dites à quoi sert chacune, qui devrait décider et si elle correspond encore au contenu actuel. Lecture seule.",
      ],
      recent: [
        "Me dire ce qui a été fusionné",
        "Listez ce qui a été fusionné ces {{slot:Période|7 derniers jours|3 derniers jours,7 derniers jours,30 derniers jours}} : ce qui a changé, qui l'a proposé et qui l'a approuvé. Signalez ce qui semble anormal. Lecture seule.",
      ],
    },
    comments: {
      answer: [
        "Répondre à ce qui m'attend",
        "Pour chaque commentaire qui attend ma réponse, lisez le contenu concerné et rédigez une courte réponse. Montrez-moi tous les brouillons et ne publiez que ceux que j'accepte.",
      ],
      open: [
        "Voir ce qui n'est pas résolu",
        "Listez les discussions non résolues, les plus anciennes d'abord : quelle est la question, qui doit répondre et depuis quand. Lecture seule.",
      ],
      decided: [
        "Réunir ce qui a été décidé",
        "Lisez les discussions de ces {{slot:Période|7 derniers jours|3 derniers jours,7 derniers jours,30 derniers jours}} et listez ce qui a été décidé et par qui, avec un lien vers chacune. Mettez à part ce qui reste à décider. Lecture seule.",
      ],
      close: [
        "Clore ce qui est réglé",
        "Trouvez les discussions non résolues dont la question a déjà sa réponse. Dites pour chacune pourquoi elle est réglée et ne la marquez comme résolue que lorsque je dis oui.",
      ],
    },
    "change-request": {
      explain: [
        "Expliquer cette modification",
        "Dites-moi simplement ce qui serait différent après cette modification. Ne l'approuvez pas et ne la refusez pas.",
      ],
      check: [
        "Chercher les problèmes",
        "Vérifiez cette modification avant que je décide : valeurs fausses ou manquantes, éléments supprimés par erreur, ce qui ne correspond pas au reste. Dites ce que vous avez vérifié. Ne l'approuvez pas et ne la refusez pas.",
      ],
      revise: [
        "Améliorer le brouillon",
        "Demandez-moi ce qui devrait changer, puis mettez à jour cette même proposition au lieu d'en créer une autre, et montrez-moi le résultat.",
      ],
      question: [
        "Interroger son auteur",
        "Aidez-moi à poser une question à la personne qui a proposé ceci. Montrez-moi d'abord le texte, puis publiez-le ici en commentaire quand je dis oui.",
      ],
    },
    tasks: {
      week: [
        "Planifier ma semaine",
        "Listez mes tâches en cours, les plus proches de l'échéance d'abord, et proposez quoi faire chaque jour de cette semaine. Signalez ce qui est en retard et ce qui attend quelqu'un d'autre. Lecture seule.",
      ],
      ask: [
        "Demander quelque chose à un collègue",
        "Je veux demander quelque chose à quelqu'un. Si je n'ai pas dit qui, quoi et pour quand, demandez-le-moi en une fois. Placez la tâche sur le contenu concerné, montrez-la-moi et ne l'envoyez que lorsque je dis oui.",
      ],
      chase: [
        "Relancer ce que j'ai demandé",
        "Trouvez ce que j'ai demandé à d'autres et qui est en retard ou sans nouvelles. Rédigez un rappel aimable pour chacun et ne les envoyez que lorsque je dis oui.",
      ],
      take: [
        "Trouver une tâche à prendre",
        "Regardez les tâches que personne n'a encore, proposez celles qui me conviennent et dites pourquoi. N'en prenez une que lorsque je l'ai choisie.",
      ],
    },
    task: {
      explain: [
        "Expliquer cette tâche",
        "Dites-moi simplement ce qui est demandé, par qui, pour quand et à quel moment c'est considéré comme fait. Ouvrez le contenu concerné et dites ce qui manque encore. Lecture seule.",
      ],
      prepare: [
        "Faites ce que vous pouvez pour moi",
        "Préparez cette tâche autant que possible et gardez le tout en brouillon. Dites-moi ce qui est prêt et ce qu'il me reste à faire, et ne terminez la tâche que lorsque je dis oui.",
      ],
      reply: [
        "Écrire une réponse",
        "Lisez la conversation de cette tâche et rédigez une réponse pour moi. Montrez-moi d'abord le texte, puis publiez-le quand je dis oui.",
      ],
      check: [
        "Vérifier si c'est fait",
        "Comparez la situation actuelle avec ce que cette tâche considère comme fait. Dites-moi point par point ce qui est rempli et ce qui ne l'est pas. Ne terminez pas encore la tâche.",
      ],
    },
    "task-group": {
      status: [
        "Voir où ils en sont",
        "Dites-moi qui a terminé, qui n'a pas terminé et ce qui bloque. Lecture seule.",
      ],
      remind: [
        "Relancer ceux qui restent",
        "Rédigez un court rappel pour ceux qui n'ont pas terminé et ne l'envoyez que lorsque je dis oui.",
      ],
    },
    person: {
      busy: [
        "Voir sur quoi cette personne travaille",
        "Dites-moi quelles tâches cette personne a encore, laquelle est la plus urgente et ce qu'elle a modifié récemment. Lecture seule.",
      ],
      ask: [
        "Lui demander quelque chose",
        "Je vous dis ce dont j'ai besoin de cette personne. Rédigez une tâche avec une date et ce qui compte comme fait, montrez-la-moi et ne l'envoyez que lorsque je dis oui.",
      ],
    },
    "personal-tasks": {
      add: [
        "Notez quelque chose pour moi",
        "Je vais vous dire ce que je dois retenir. Notez-le comme tâche personnelle au bon jour, puis confirmez-le-moi.",
      ],
      week: [
        "Planifier ma semaine",
        "Mettez côte à côte mes tâches personnelles et celles que d'autres m'ont confiées, et proposez quoi faire chaque jour de cette semaine. Lecture seule.",
      ],
      tidy: [
        "Faire le ménage",
        "Parcourez mes tâches personnelles en retard ou qui semblent terminées. Interrogez-moi sur toutes en une fois, puis terminez-les ou déplacez-les selon mes réponses.",
      ],
    },
    assets: {
      find: [
        "Trouver un fichier",
        "Je cherche un fichier. Demandez-moi ce dont je me souviens, cherchez dans les noms et le texte des fichiers, et montrez-moi les plus proches avec leurs liens. Lecture seule.",
      ],
      unused: [
        "Voir ce qui prend de la place",
        "Listez les plus gros fichiers et ceux que rien n'utilise. N'en supprimez aucun.",
      ],
    },
    asset: {
      read: [
        "Dites-moi ce qu'il contient",
        "Lisez ce fichier et donnez-moi l'essentiel, avec la page ou la ligne quand c'est utile. Si son texte est illisible, dites-le. Lecture seule.",
      ],
      where: [
        "Voir où il est utilisé",
        "Dites-moi quelles pages et quels enregistrements utilisent ce fichier, et ce qui serait touché s'il était remplacé ou supprimé. Lecture seule.",
      ],
      records: [
        "En faire des enregistrements",
        "Extrayez les lignes utiles de ce fichier. Montrez-moi un échantillon et la table où elles iraient, et ajoutez-les quand je dis oui.",
      ],
    },
    agents: {
      choose: [
        "Choisir le bon agent",
        "Demandez-moi ce que je veux faire si je ne l'ai pas dit, puis dites-moi lequel des agents d'ici convient et pourquoi. Lecture seule.",
      ],
      ask: [
        "Confier quelque chose à un agent",
        "Je veux qu'un des agents d'ici fasse quelque chose. Aidez-moi à le formuler, montrez-moi le texte, envoyez-le quand je dis oui et dites-moi ce qui revient.",
      ],
    },
    agent: {
      use: [
        "Que peut-il faire pour moi",
        "Dites-moi à quoi cet agent est bon, s'il est prêt à l'emploi et trois choses que je pourrais lui demander ici. Lecture seule.",
      ],
      ask: [
        "Lui confier un travail",
        "Aidez-moi à formuler une demande pour cet agent, montrez-moi le texte, envoyez-le quand je dis oui et dites-moi ce qui revient.",
      ],
    },
    templates: {
      choose: [
        "Trouver un modèle pour moi",
        "Demandez-moi en une question ce qu'il me faut, puis proposez jusqu'à trois modèles et ce que chacun m'apporte. N'installez rien pour l'instant.",
      ],
      install: [
        "En choisir un et le préparer",
        "Aidez-moi à choisir un modèle, installez-le quand je dis oui, puis remplacez le contenu d'exemple par le mien.",
      ],
    },
    template: {
      explain: [
        "Ce que j'obtiens",
        "Dites-moi simplement ce que ce modèle ajoute, à qui il s'adresse et ce que je devrais remplir. Ne l'installez pas encore.",
      ],
      install: [
        "L'installer et l'adapter",
        "Demandez-moi ce que vous devez savoir, installez ce modèle, puis remplacez le contenu d'exemple par le mien.",
      ],
    },
    search: {
      answer: [
        "Répondre à partir de cet espace",
        "Répondez à ma question à partir de ce qui est écrit dans cet espace, avec un lien vers chaque source. Si ce n'est pas ici, dites-le au lieu de deviner. Pas encore de question ? Demandez-la-moi.",
      ],
      collect: [
        "Rassembler tout sur un sujet",
        "Trouvez tout ce qu'il y a ici sur un sujet : pages, enregistrements, fichiers et commentaires. Regroupez, le plus récent d'abord, avec des liens. Pas encore de sujet ? Demandez-le-moi. Lecture seule.",
      ],
    },
    playbooks: {
      list: [
        "Que puis-je demander ici",
        "Listez simplement les compétences et les prompts enregistrés de cet espace : ce que fait chacun et quand l'utiliser. Lecture seule.",
      ],
      make: [
        "Enregistrer ce que je fais souvent",
        "Je vais décrire quelque chose que je fais sans cesse. Convenez avec moi d'un nom et des étapes, enregistrez-le ici comme compétence, puis essayez-le une fois.",
      ],
      review: [
        "Voir lesquelles sont dépassées",
        "Lisez les compétences d'ici. Signalez les étapes qui ne correspondent plus à l'espace et celles qui font double emploi. Proposez des corrections, sans rien modifier pour l'instant.",
      ],
    },
    activity: {
      summary: [
        "Résumer ce qui s'est passé",
        "Résumez ce qui a changé ces {{slot:Période|7 derniers jours|2 derniers jours,7 derniers jours,30 derniers jours}} : qui a fait quoi, par sujet, le plus important d'abord. Lecture seule.",
      ],
      agents: [
        "Voir ce que les agents ont fait",
        "Listez ce que les agents ont modifié ces {{slot:Période|7 derniers jours|2 derniers jours,7 derniers jours,30 derniers jours}} : pour qui, quoi, et si cela semble juste. Lecture seule.",
      ],
      undo: [
        "Retrouver une modification et l'annuler",
        "Quelque chose ici n'est plus comme avant. Demandez-moi quoi, trouvez qui l'a modifié et quand, montrez-moi l'avant et l'après, et remettez-le en état quand je dis oui.",
      ],
    },
    schedules: {
      explain: [
        "Expliquer ce qui tourne tout seul",
        "Listez ce qui s'exécute tout seul dans cet espace : ce que cela fait, à quelle fréquence, la prochaine fois et si la dernière a réussi. Lecture seule.",
      ],
      create: [
        "Programmer une action régulière",
        "Je veux que quelque chose soit fait régulièrement. Convenez avec moi de quoi, à quelle fréquence et pour qui est le résultat, mettez-le en place et dites-moi quand il s'exécute la première fois.",
      ],
      fix: [
        "Réparer ce qui a échoué",
        "Trouvez les planifications qui ont échoué ou ont été sautées, dites-moi pourquoi et réparez-les quand je dis oui.",
      ],
    },
    archived: {
      restore: [
        "Faire revenir quelque chose",
        "Je cherche quelque chose qui a été supprimé. Demandez-moi quoi, trouvez-le, montrez-moi ce qui reviendrait avec, et restaurez-le quand je dis oui.",
      ],
      review: [
        "Voir ce qui a été supprimé",
        "Listez ce qui a été supprimé récemment et par qui, et signalez ce qui ressemble à une erreur. Ne restaurez et ne supprimez rien.",
      ],
    },
    graph: {
      explain: [
        "Expliquer les liens",
        "Dites-moi simplement comment les tables de cet espace sont reliées et lesquelles les autres utilisent le plus. Lecture seule.",
      ],
      loose: [
        "Trouver ce qui est isolé",
        "Trouvez les tables vers lesquelles rien ne pointe mais qui devraient être reliées, et proposez à quoi. Ne modifiez rien pour l'instant.",
      ],
    },
    apps: {
      list: [
        "À quoi servent ces applications",
        "Dites-moi ce que fait chaque application d'ici, qui l'utiliserait et avec quelles tables elle travaille. Lecture seule.",
      ],
      build: [
        "Créer une application",
        "Je veux une petite application sur notre contenu. Demandez-moi qui l'utilise et pour quoi, montrez-moi d'abord un plan, puis créez-la.",
      ],
    },
    "embed-links": {
      review: [
        "Vérifier les liens d'intégration",
        "Listez tous les liens d'intégration : ce qu'ils montrent, qui les a créés et quand ils prennent fin. Signalez ceux qui montrent du contenu privé ou ne servent plus. N'en modifiez aucun.",
      ],
      create: [
        "Créer un lien d'intégration",
        "Créez un lien d'intégration en lecture seule pour un contenu de cet espace. Demandez-moi lequel et pour combien de temps, puis donnez-moi le lien.",
      ],
      revoke: [
        "Désactiver les anciens",
        "Trouvez les liens d'intégration dont nous n'avons plus besoin, montrez-moi la liste et désactivez-les quand je dis oui.",
      ],
    },
    shared: {
      review: [
        "Vérifier ce qui est public",
        "Listez tout ce que des personnes extérieures peuvent ouvrir dans cet espace. Signalez ce qui ne devrait sans doute pas l'être : données personnelles, prix, brouillons. Ne modifiez rien.",
      ],
      close: [
        "Arrêter un partage",
        "Montrez-moi ce qui est partagé publiquement et demandez-moi quoi fermer. Fermez seulement cela et laissez le reste en l'état.",
      ],
    },
    insights: {
      explain: [
        "Expliquer où nous en sommes",
        "Regardez les modifications et l'activité de ces {{slot:Période|30 derniers jours|7 derniers jours,30 derniers jours,90 derniers jours}} et dites-moi simplement : en faisons-nous plus ou moins qu'avant, quelles personnes et quels agents en ont fait le plus, et ce qui attend depuis trop longtemps. Lecture seule.",
      ],
    },
    spaces: {
      waiting: [
        "Vérifier tous mes espaces",
        "Parcourez les espaces dont je fais partie et dites-moi où quelque chose m'attend, le plus urgent d'abord. Lecture seule.",
      ],
      create: [
        "Préparer un nouvel espace",
        "Aidez-moi à préparer un nouvel espace. Convenez avec moi du nom et de son usage, créez-le, puis proposez des dossiers pour commencer.",
      ],
    },
    "settings-space-instructions": {
      write: [
        "Les écrire avec moi",
        "Regardez d'abord l'espace, puis aidez-moi à écrire ce que les agents doivent savoir ici : où se trouvent les choses, quoi faire et quoi ne jamais faire. Montrez-moi le texte et enregistrez-le quand je dis oui.",
      ],
      check: [
        "Les vérifier",
        "Lisez ces instructions et dites-moi ce qui est peu clair, dépassé ou ne correspond pas à l'espace. Proposez une meilleure formulation, sans rien enregistrer pour l'instant.",
      ],
    },
    "settings-space-integrations": {
      connect: [
        "Connecter un service",
        "Je veux que les agents d'ici utilisent un autre service. Montrez-moi ce qui peut être connecté, donnez-moi le lien de connexion et vérifiez ensuite que cela marche. Ne me demandez jamais de mot de passe.",
      ],
      use: [
        "Que puis-je en faire",
        "Dites-moi quels services sont connectés, s'ils marchent toujours et trois choses utiles que vous pourriez en faire ici. Lecture seule.",
      ],
    },
    "settings-webhooks": {
      create: [
        "Prévenir un autre système",
        "Je veux qu'un autre système soit prévenu quand quelque chose se passe ici. Demandez-moi quels événements et à quelle adresse, mettez-le en place, envoyez un test et dites-moi le résultat.",
      ],
      check: [
        "Trouver pourquoi l'un échoue",
        "Regardez les derniers envois de ces webhooks. Dites-moi lesquels ont échoué, pourquoi et comment réparer. Ne modifiez rien pour l'instant.",
      ],
    },
    "settings-people": {
      invite: [
        "Inviter quelqu'un",
        "Invitez quelqu'un dans cet espace. Demandez-moi son e-mail et ce que cette personne pourra faire, confirmez-le-moi, puis envoyez quand je dis oui.",
      ],
      pending: [
        "Voir qui n'est pas encore entré",
        "Listez les invitations en attente, les liens d'invitation et les demandes d'accès, et signalez les anciens. N'en modifiez aucun.",
      ],
    },
    "settings-permissions": {
      review: [
        "Voir qui peut faire quoi",
        "Dites-moi simplement ce que les membres de cet espace peuvent faire et voir par défaut, et sur quel contenu certains ont plus de droits. Signalez ce qui semble trop ouvert. Ne modifiez rien.",
      ],
      change: [
        "Changer ce que les membres peuvent faire",
        "Modifiez ce que les membres de cet espace peuvent faire par défaut : écrire, seulement proposer des modifications ou seulement lire. Demandez-moi lequel choisir, dites-moi ce qu'ils ne pourront plus faire, et faites le changement quand j'aurai dit oui.",
      ],
    },
    "settings-billing": {
      explain: [
        "Expliquer notre offre",
        "Dites-moi quelle offre a cet espace, ce qu'elle comprend, ce qui est utilisé et quand elle se termine ou se renouvelle. Prévenez-moi si une limite est proche. N'achetez et ne modifiez rien.",
      ],
    },
  },
};

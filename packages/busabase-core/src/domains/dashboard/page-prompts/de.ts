import type { PagePromptCopy } from "./catalog";

export const copy: PagePromptCopy = {
  intro:
    "Kopieren Sie eine dieser Bitten in Ihren Agent. Sie enthält die Adresse dieser Seite, also weiß er, wo er arbeiten soll.",
  lead: "Folgen Sie dieser Adresse, es geht um {what} in {product}:",
  page: "die Seite „{page}“",
  things: {
    "change-request": "diese Änderungsanfrage",
    task: "diese Aufgabe",
    "task-group": "diese gemeinsam erteilten Aufgaben",
    person: "die Seite dieses Mitglieds",
    "personal-tasks": "meine persönlichen Aufgaben",
    asset: "diese Datei",
    agent: "diesen Agent",
    template: "diese Vorlage",
    insights: "die Aktivitätszahlen dieses Space",
    spaces: "die Spaces, zu denen ich gehöre",
    "settings-space-instructions": "die Anweisungen dieses Space für Agents",
    "settings-space-integrations": "die mit diesem Space verbundenen externen Dienste",
    "settings-webhooks": "die Webhooks dieses Space",
    "settings-people": "die Mitglieder dieses Space",
    "settings-permissions": "was Mitglieder dieses Space tun und sehen können",
    "settings-billing": "den Tarif dieses Space",
  },
  titled: {
    "change-request": "die Änderungsanfrage „{title}“",
    task: "die Aufgabe „{title}“",
    asset: "die Datei „{title}“",
    person: "die Seite des Mitglieds „{title}“",
  },
  prompts: {
    home: {
      needsMe: [
        "Zeigen, was auf mich wartet",
        "Sehen Sie nach, was hier auf mich wartet, das Dringendste zuerst. Je ein einfacher Satz: was es ist, wer wartet und bis wann. Sagen Sie es mir nur, tun Sie noch nichts.",
      ],
      catchUp: [
        "Mich auf den Stand bringen",
        "Sagen Sie mir, was sich in diesem Space in den letzten {{slot:Zeitraum|7 Tagen|3 Tagen,7 Tagen,30 Tagen}} geändert hat: die wenigen wichtigen Dinge, von wem, und was falsch aussieht. Nur lesen.",
      ],
      tour: [
        "Mir den Space zeigen",
        "Erklären Sie diesen Space für jemanden, der neu ist: wofür er da ist, die wichtigsten Ordner und Tabellen und wo man anfängt. Nur lesen.",
      ],
      save: [
        "Hier etwas ablegen",
        "Ich gebe Ihnen eine Datei, einen Link oder einen Text. Finden Sie heraus, wohin er in diesem Space gehört, nennen Sie mir den Ort und legen Sie ihn dort ab.",
      ],
    },
    inbox: {
      sort: [
        "Meinen Posteingang ordnen",
        "Teilen Sie, was auf mich wartet, in drei Gruppen: heute entscheiden, kann warten, nur zur Kenntnis. Begründen Sie es in wenigen Worten. Nur lesen.",
      ],
      explain: [
        "Zu prüfende Änderungen erklären",
        "Sagen Sie mir zu jeder Änderung, die auf meine Prüfung wartet, in einfachen Worten, was anders würde, wer sie vorgeschlagen hat und was riskant ist. Genehmigen oder lehnen Sie keine ab.",
      ],
      oneByOne: [
        "Einzeln mit mir durchgehen",
        "Gehen Sie mit mir durch, was auf mich wartet, eins nach dem anderen: zeigen Sie es, sagen Sie, was Sie tun würden, und warten Sie auf meine Antwort. Tun Sie nur, was ich antworte.",
      ],
      broken: [
        "Herausfinden, was fehlschlug",
        "Sehen Sie sich die Automatisierungen an, die fehlgeschlagen oder stehen geblieben sind. Sagen Sie mir, was jede tun sollte, warum sie stoppte und wie man sie repariert. Ändern Sie noch nichts.",
      ],
    },
    "change-requests": {
      sort: [
        "Offene Änderungen ordnen",
        "Teilen Sie die offenen Change Requests in drei Gruppen: unbedenklich, genauer ansehen, veraltet. Je ein einfacher Satz. Genehmigen oder lehnen Sie keinen ab.",
      ],
      together: [
        "Mit mir einzeln prüfen",
        "Gehen Sie mit mir die offenen Change Requests durch, einen nach dem anderen: was anders würde, was Sie tun würden und warum. Warten Sie auf meine Antwort und tun Sie nur, was ich antworte.",
      ],
      stuck: [
        "Finden, was feststeckt",
        "Finden Sie die Change Requests, die am längsten warten oder die niemand prüft. Sagen Sie zu jedem, wofür er ist, wer entscheiden sollte und ob er noch zum heutigen Inhalt passt. Nur lesen.",
      ],
      recent: [
        "Zeigen, was gemergt wurde",
        "Listen Sie auf, was in den letzten {{slot:Zeitraum|7 Tagen|3 Tagen,7 Tagen,30 Tagen}} gemergt wurde: was jetzt anders ist, wer es vorgeschlagen und wer es genehmigt hat. Weisen Sie auf Auffälliges hin. Nur lesen.",
      ],
    },
    comments: {
      answer: [
        "Beantworten, was auf mich wartet",
        "Lesen Sie zu jedem Kommentar, der auf meine Antwort wartet, den zugehörigen Inhalt und entwerfen Sie eine kurze Antwort. Zeigen Sie mir alle Entwürfe und senden Sie nur die, denen ich zustimme.",
      ],
      open: [
        "Zeigen, was noch offen ist",
        "Listen Sie die offenen Diskussionen auf, die ältesten zuerst: worum es geht, wer antworten muss und seit wann. Nur lesen.",
      ],
      decided: [
        "Beschlüsse zusammentragen",
        "Lesen Sie die Diskussionen aus den letzten {{slot:Zeitraum|7 Tagen|3 Tagen,7 Tagen,30 Tagen}} und listen Sie auf, was beschlossen wurde und von wem, jeweils mit Link. Führen Sie Offenes getrennt auf. Nur lesen.",
      ],
      close: [
        "Geklärtes abschließen",
        "Finden Sie offene Diskussionen, deren Frage schon beantwortet ist. Sagen Sie zu jeder, warum sie geklärt ist, und markieren Sie sie erst als erledigt, wenn ich Ja sage.",
      ],
    },
    "change-request": {
      explain: [
        "Diese Änderung erklären",
        "Sagen Sie mir in einfachen Worten, was nach dieser Änderung anders wäre. Genehmigen oder lehnen Sie sie nicht ab.",
      ],
      check: [
        "Nach Problemen suchen",
        "Prüfen Sie diese Änderung, bevor ich entscheide: falsche oder fehlende Werte, versehentlich Entferntes, was nicht zum Rest passt. Sagen Sie, was Sie geprüft haben. Genehmigen oder lehnen Sie sie nicht ab.",
      ],
      revise: [
        "Den Entwurf verbessern",
        "Fragen Sie mich, was anders sein soll, aktualisieren Sie dann genau diesen Vorschlag statt einen neuen anzulegen, und zeigen Sie mir das Ergebnis.",
      ],
      question: [
        "Die Person dahinter fragen",
        "Helfen Sie mir, der Person, die das vorgeschlagen hat, eine Frage zu stellen. Zeigen Sie mir zuerst den Text und posten Sie ihn hier als Kommentar, sobald ich Ja sage.",
      ],
    },
    tasks: {
      week: [
        "Meine Woche planen",
        "Listen Sie meine offenen Aufgaben auf, die zuerst fälligen oben, und schlagen Sie vor, was ich diese Woche an welchem Tag mache. Nennen Sie, was überfällig ist und was auf andere wartet. Nur lesen.",
      ],
      ask: [
        "Ein Teammitglied um etwas bitten",
        "Ich möchte jemanden um etwas bitten. Wenn ich nicht gesagt habe, wen, was und bis wann, fragen Sie mich in einem Zug. Hängen Sie die Aufgabe an den passenden Inhalt, zeigen Sie sie mir und senden Sie sie erst, wenn ich Ja sage.",
      ],
      chase: [
        "Nachfassen, worum ich gebeten habe",
        "Finden Sie, worum ich andere gebeten habe und was überfällig oder still geworden ist. Schreiben Sie je eine freundliche Erinnerung und senden Sie sie erst, wenn ich Ja sage.",
      ],
      take: [
        "Etwas finden, das ich übernehmen kann",
        "Sehen Sie sich die Aufgaben an, die noch niemand hat, schlagen Sie passende für mich vor und sagen Sie, warum. Übernehmen Sie eine erst, wenn ich sie auswähle.",
      ],
    },
    task: {
      explain: [
        "Diese Aufgabe erklären",
        "Sagen Sie mir in einfachen Worten, worum gebeten wird, von wem, bis wann und wann sie als erledigt gilt. Öffnen Sie den zugehörigen Inhalt und sagen Sie, was noch fehlt. Nur lesen.",
      ],
      prepare: [
        "So viel wie möglich vorbereiten",
        "Bereiten Sie von dieser Aufgabe vor, was Sie können, und lassen Sie es als Entwurf. Sagen Sie mir, was fertig ist und was mir bleibt, und schließen Sie die Aufgabe erst ab, wenn ich Ja sage.",
      ],
      reply: [
        "Eine Antwort schreiben",
        "Lesen Sie das Gespräch zu dieser Aufgabe und entwerfen Sie eine Antwort für mich. Zeigen Sie mir zuerst den Text und posten Sie ihn, sobald ich Ja sage.",
      ],
      check: [
        "Prüfen, ob sie erledigt ist",
        "Vergleichen Sie den jetzigen Stand mit dem, was laut Aufgabe als erledigt gilt. Sagen Sie mir Punkt für Punkt, was erfüllt ist und was nicht. Schließen Sie die Aufgabe noch nicht ab.",
      ],
    },
    "task-group": {
      status: [
        "Sehen, wie weit alle sind",
        "Sagen Sie mir, wer fertig ist, wer nicht und wo es hakt. Nur lesen.",
      ],
      remind: [
        "Die Übrigen erinnern",
        "Schreiben Sie eine kurze Erinnerung an alle, die noch nicht fertig sind, und senden Sie sie erst, wenn ich Ja sage.",
      ],
    },
    person: {
      busy: [
        "Sehen, woran die Person arbeitet",
        "Sagen Sie mir, welche offenen Aufgaben diese Person hat, was zuerst fällig ist und was sie zuletzt geändert hat. Nur lesen.",
      ],
      ask: [
        "Um etwas bitten",
        "Ich sage Ihnen, was ich von dieser Person brauche. Schreiben Sie daraus eine Aufgabe mit Termin und Ziel, zeigen Sie sie mir und senden Sie sie erst, wenn ich Ja sage.",
      ],
    },
    "personal-tasks": {
      add: [
        "Etwas für mich notieren",
        "Ich sage Ihnen, woran ich denken muss. Notieren Sie es als persönliche Aufgabe mit dem richtigen Tag und bestätigen Sie es mir.",
      ],
      week: [
        "Meine Woche planen",
        "Legen Sie meine persönlichen Aufgaben neben die, die andere mir gegeben haben, und schlagen Sie vor, was ich diese Woche an welchem Tag mache. Nur lesen.",
      ],
      tidy: [
        "Alte aufräumen",
        "Gehen Sie meine überfälligen oder offenbar erledigten persönlichen Aufgaben durch. Fragen Sie mich in einem Zug danach und schließen oder verschieben Sie sie nach meiner Antwort.",
      ],
    },
    assets: {
      find: [
        "Eine Datei finden",
        "Ich suche eine Datei. Fragen Sie mich, woran ich mich erinnere, durchsuchen Sie Namen und Text und zeigen Sie mir die besten Treffer mit Links. Nur lesen.",
      ],
      unused: [
        "Sehen, was Platz braucht",
        "Listen Sie die größten Dateien auf und die, die nirgends verwendet werden. Löschen Sie keine.",
      ],
    },
    asset: {
      read: [
        "Sagen, was darin steht",
        "Lesen Sie diese Datei und nennen Sie mir das Wichtigste, wo es hilft mit Seite oder Zeile. Wenn sich der Text nicht lesen lässt, sagen Sie es. Nur lesen.",
      ],
      where: [
        "Sehen, wo sie verwendet wird",
        "Sagen Sie mir, welche Seiten und Datensätze diese Datei verwenden und was betroffen wäre, wenn sie ersetzt oder gelöscht würde. Nur lesen.",
      ],
      records: [
        "Datensätze daraus machen",
        "Holen Sie die brauchbaren Zeilen aus dieser Datei. Zeigen Sie mir ein Beispiel und die Tabelle, in die sie kämen, und fügen Sie sie hinzu, sobald ich Ja sage.",
      ],
    },
    agents: {
      choose: [
        "Den passenden Agent wählen",
        "Fragen Sie mich, was ich vorhabe, falls ich es nicht gesagt habe, und sagen Sie mir, welcher Agent hier dazu passt und warum. Nur lesen.",
      ],
      ask: [
        "Einem Agent etwas übergeben",
        "Einer der Agents hier soll etwas tun. Helfen Sie mir beim Formulieren, zeigen Sie mir den Text, senden Sie ihn, sobald ich Ja sage, und berichten Sie, was zurückkommt.",
      ],
    },
    agent: {
      use: [
        "Was er für mich tun kann",
        "Sagen Sie mir, worin dieser Agent gut ist, ob er einsatzbereit ist, und drei Dinge, um die ich ihn hier bitten könnte. Nur lesen.",
      ],
      ask: [
        "Ihm einen Auftrag geben",
        "Helfen Sie mir, einen Auftrag für diesen Agent zu formulieren, zeigen Sie mir den Text, senden Sie ihn, sobald ich Ja sage, und berichten Sie, was zurückkommt.",
      ],
    },
    templates: {
      choose: [
        "Eine Vorlage für mich finden",
        "Fragen Sie mich in einer Frage, was ich brauche, und schlagen Sie bis zu drei Vorlagen vor, mit dem, was mir jede bringt. Installieren Sie noch nichts.",
      ],
      install: [
        "Eine auswählen und einrichten",
        "Helfen Sie mir, eine Vorlage auszuwählen, installieren Sie sie, sobald ich Ja sage, und ersetzen Sie die Beispielinhalte durch meine.",
      ],
    },
    template: {
      explain: [
        "Was ich bekomme",
        "Sagen Sie mir in einfachen Worten, was diese Vorlage hinzufügt, für wen sie ist und was ich ausfüllen müsste. Installieren Sie sie noch nicht.",
      ],
      install: [
        "Installieren und anpassen",
        "Fragen Sie mich, was Sie wissen müssen, installieren Sie diese Vorlage und ersetzen Sie die Beispielinhalte durch meine.",
      ],
    },
    search: {
      answer: [
        "Aus diesem Space antworten",
        "Beantworten Sie meine Frage aus dem, was in diesem Space steht, mit einem Link zu jeder Quelle. Steht es hier nicht, sagen Sie das, statt zu raten. Noch keine Frage? Fragen Sie mich danach.",
      ],
      collect: [
        "Alles zu einem Thema sammeln",
        "Finden Sie alles, was es hier zu einem Thema gibt: Seiten, Datensätze, Dateien und Kommentare. Gruppiert, das Neueste zuerst, mit Links. Noch kein Thema? Fragen Sie mich danach. Nur lesen.",
      ],
    },
    playbooks: {
      list: [
        "Was ich hier verlangen kann",
        "Listen Sie die Skills und gespeicherten Prompts dieses Space in einfachen Worten auf: was sie tun und wann man sie nutzt. Nur lesen.",
      ],
      make: [
        "Speichern, was ich oft tue",
        "Ich beschreibe etwas, das ich immer wieder tue. Einigen Sie sich mit mir auf Name und Schritte, speichern Sie es hier als Skill und probieren Sie es einmal aus.",
      ],
      review: [
        "Sehen, welche veraltet sind",
        "Lesen Sie die Skills hier. Nennen Sie Schritte, die nicht mehr zum Space passen, und Skills, die dasselbe tun. Schlagen Sie Verbesserungen vor, ändern Sie aber noch nichts.",
      ],
    },
    activity: {
      summary: [
        "Zusammenfassen, was passiert ist",
        "Fassen Sie zusammen, was sich in den letzten {{slot:Zeitraum|7 Tagen|2 Tagen,7 Tagen,30 Tagen}} geändert hat: wer was getan hat, nach Themen, das Wichtigste zuerst. Nur lesen.",
      ],
      agents: [
        "Sehen, was Agents getan haben",
        "Listen Sie auf, was Agents in den letzten {{slot:Zeitraum|7 Tagen|2 Tagen,7 Tagen,30 Tagen}} geändert haben: für wen, was, und ob es richtig aussieht. Nur lesen.",
      ],
      undo: [
        "Eine Änderung finden und zurücknehmen",
        "Etwas ist hier nicht mehr, wie es war. Fragen Sie mich, was, finden Sie heraus, wer es wann geändert hat, zeigen Sie mir vorher und nachher und stellen Sie es wieder her, sobald ich Ja sage.",
      ],
    },
    schedules: {
      explain: [
        "Erklären, was von allein läuft",
        "Listen Sie auf, was in diesem Space von allein läuft: was es tut, wie oft, wann als Nächstes und ob es zuletzt geklappt hat. Nur lesen.",
      ],
      create: [
        "Etwas Regelmäßiges einrichten",
        "Etwas soll regelmäßig erledigt werden. Klären Sie mit mir, was, wie oft und wer das Ergebnis bekommt, richten Sie es ein und sagen Sie mir, wann es zum ersten Mal läuft.",
      ],
      fix: [
        "Fehlgeschlagenes reparieren",
        "Finden Sie die Zeitpläne, die fehlgeschlagen sind oder übersprungen wurden, sagen Sie mir, warum, und reparieren Sie sie, sobald ich Ja sage.",
      ],
    },
    archived: {
      restore: [
        "Etwas zurückholen",
        "Ich suche etwas, das gelöscht wurde. Fragen Sie mich, was, finden Sie es, zeigen Sie mir, was mit zurückkäme, und stellen Sie es wieder her, sobald ich Ja sage.",
      ],
      review: [
        "Sehen, was gelöscht wurde",
        "Listen Sie auf, was kürzlich gelöscht wurde und von wem, und nennen Sie, was nach einem Versehen aussieht. Stellen Sie nichts wieder her und löschen Sie nichts.",
      ],
    },
    graph: {
      explain: [
        "Die Verbindungen erklären",
        "Sagen Sie mir in einfachen Worten, wie die Tabellen dieses Space zusammenhängen und welche die anderen am meisten nutzen. Nur lesen.",
      ],
      loose: [
        "Lose Enden finden",
        "Finden Sie Tabellen, auf die nichts verweist, die aber verbunden sein sollten, und schlagen Sie vor, womit. Ändern Sie noch nichts.",
      ],
    },
    apps: {
      list: [
        "Wofür diese Apps sind",
        "Sagen Sie mir, was jede App hier tut, wer sie nutzen würde und mit welchen Tabellen sie arbeitet. Nur lesen.",
      ],
      build: [
        "Eine App bauen",
        "Ich möchte eine kleine App auf unseren Inhalten. Fragen Sie mich, wer sie wofür nutzt, zeigen Sie mir zuerst einen Plan und bauen Sie sie dann.",
      ],
    },
    "embed-links": {
      review: [
        "Einbettungslinks prüfen",
        "Listen Sie alle Einbettungslinks auf: was sie zeigen, wer sie erstellt hat und wann sie enden. Nennen Sie die, die Privates zeigen oder nicht mehr gebraucht werden. Ändern Sie keinen.",
      ],
      create: [
        "Einen Einbettungslink erstellen",
        "Erstellen Sie einen schreibgeschützten Einbettungslink für etwas in diesem Space. Fragen Sie mich, wofür und wie lange, und geben Sie mir den Link.",
      ],
      revoke: [
        "Alte abschalten",
        "Finden Sie die Einbettungslinks, die wir nicht mehr brauchen, zeigen Sie mir die Liste und schalten Sie sie ab, sobald ich Ja sage.",
      ],
    },
    shared: {
      review: [
        "Prüfen, was öffentlich ist",
        "Listen Sie alles in diesem Space auf, das Außenstehende öffnen können. Nennen Sie, was wohl nicht öffentlich sein sollte: persönliche Daten, Preise, Entwürfe. Ändern Sie nichts.",
      ],
      close: [
        "Eine Freigabe beenden",
        "Zeigen Sie mir, was öffentlich freigegeben ist, und fragen Sie mich, was geschlossen werden soll. Schließen Sie nur das und lassen Sie den Rest, wie er ist.",
      ],
    },
    insights: {
      explain: [
        "Erklären, wie wir vorankommen",
        "Sehen Sie sich die Änderungen und Aktivitäten der letzten {{slot:Zeitraum|30 Tage|7 Tage,30 Tage,90 Tage}} an und sagen Sie mir in einfachen Worten: ob wir mehr oder weniger tun als vorher, welche Personen und Agents am meisten getan haben und was zu lange wartet. Nur lesen.",
      ],
    },
    spaces: {
      waiting: [
        "Alle meine Spaces prüfen",
        "Gehen Sie die Spaces durch, zu denen ich gehöre, und sagen Sie mir, wo etwas auf mich wartet, das Dringendste zuerst. Nur lesen.",
      ],
      create: [
        "Einen neuen Space einrichten",
        "Helfen Sie mir, einen neuen Space einzurichten. Klären Sie mit mir Name und Zweck, legen Sie ihn an und schlagen Sie Ordner für den Anfang vor.",
      ],
    },
    "settings-space-instructions": {
      write: [
        "Mit mir zusammen schreiben",
        "Sehen Sie sich zuerst den Space an und helfen Sie mir dann aufzuschreiben, was Agents hier wissen müssen: wo was ist, was zu tun ist und was nie. Zeigen Sie mir den Text und speichern Sie ihn, sobald ich Ja sage.",
      ],
      check: [
        "Prüfen",
        "Lesen Sie diese Anweisungen und sagen Sie mir, was unklar oder veraltet ist oder nicht zum Space passt. Schlagen Sie einen besseren Text vor, speichern Sie aber noch nichts.",
      ],
    },
    "settings-space-integrations": {
      connect: [
        "Einen Dienst verbinden",
        "Die Agents hier sollen einen weiteren Dienst nutzen. Zeigen Sie mir, was sich verbinden lässt, geben Sie mir den Link zum Anmelden und prüfen Sie danach, ob es klappt. Fragen Sie mich nie nach einem Passwort.",
      ],
      use: [
        "Was ich damit tun kann",
        "Sagen Sie mir, welche Dienste verbunden sind, ob sie noch funktionieren, und drei nützliche Dinge, die Sie hier damit tun könnten. Nur lesen.",
      ],
    },
    "settings-webhooks": {
      create: [
        "Ein anderes System benachrichtigen",
        "Ein anderes System soll erfahren, wenn hier etwas passiert. Fragen Sie mich, welche Ereignisse und welche Adresse, richten Sie es ein, senden Sie einen Test und sagen Sie mir das Ergebnis.",
      ],
      check: [
        "Herausfinden, warum einer scheitert",
        "Sehen Sie sich die letzten Zustellungen dieser Webhooks an. Sagen Sie mir, welche fehlschlugen, warum, und wie man es behebt. Ändern Sie noch nichts.",
      ],
    },
    "settings-people": {
      invite: [
        "Jemanden einladen",
        "Laden Sie jemanden in diesen Space ein. Fragen Sie mich nach der E-Mail-Adresse und was die Person tun darf, bestätigen Sie es mir und senden Sie die Einladung, sobald ich Ja sage.",
      ],
      pending: [
        "Sehen, wer noch fehlt",
        "Listen Sie offene Einladungen, Einladungslinks und Beitrittsanfragen auf und nennen Sie die alten. Ändern Sie keine.",
      ],
    },
    "settings-permissions": {
      review: [
        "Prüfen, wer was darf",
        "Sagen Sie mir in einfachen Worten, was Mitglieder dieses Space standardmäßig tun und sehen können und bei welchen Inhalten jemand mehr darf. Nennen Sie alles, was zu offen wirkt. Ändern Sie nichts davon.",
      ],
      change: [
        "Ändern, was Mitglieder dürfen",
        "Ändern Sie, was Mitglieder dieses Space standardmäßig tun können: schreiben, nur Änderungen vorschlagen oder nur lesen. Fragen Sie mich, was es sein soll, sagen Sie mir, was danach nicht mehr geht, und ändern Sie es, sobald ich Ja sage.",
      ],
    },
    "settings-billing": {
      explain: [
        "Unseren Tarif erklären",
        "Sagen Sie mir, welchen Tarif dieser Space hat, was er enthält, wie viel genutzt ist und wann er endet oder sich verlängert. Sagen Sie Bescheid, wenn wir nah an einer Grenze sind. Kaufen oder ändern Sie nichts.",
      ],
    },
  },
};

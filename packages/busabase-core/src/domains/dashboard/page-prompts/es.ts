import type { PagePromptCopy } from "./catalog";

export const copy: PagePromptCopy = {
  intro:
    "Copia una de estas peticiones para tu agente. Lleva la dirección de esta página, así que sabrá dónde trabajar.",
  lead: "Sigue esta dirección para trabajar con {what} de {product}:",
  page: "la página «{page}»",
  things: {
    "change-request": "esta solicitud de cambio",
    task: "esta tarea",
    "task-group": "estas tareas, pedidas de una vez",
    person: "la página de este miembro",
    "personal-tasks": "mis tareas personales",
    asset: "este archivo",
    agent: "este agente",
    template: "esta plantilla",
    insights: "las cifras de actividad de este espacio",
    spaces: "los espacios a los que pertenezco",
    "settings-space-instructions": "las instrucciones que este espacio da a los agentes",
    "settings-space-integrations": "los servicios externos conectados a este espacio",
    "settings-webhooks": "los webhooks de este espacio",
    "settings-people": "los miembros de este espacio",
    "settings-permissions": "lo que los miembros de este espacio pueden hacer y ver",
    "settings-billing": "el plan de este espacio",
  },
  titled: {
    "change-request": "la solicitud de cambio «{title}»",
    task: "la tarea «{title}»",
    asset: "el archivo «{title}»",
    person: "la página del miembro «{title}»",
  },
  prompts: {
    home: {
      needsMe: [
        "Ver qué me espera",
        "Mira todo lo que espera algo de mí aquí, lo más urgente primero. Una frase sencilla para cada cosa: qué es, quién espera y para cuándo. Solo dímelo, no hagas nada todavía.",
      ],
      catchUp: [
        "Ponme al día",
        "Dime qué ha cambiado en este espacio en los últimos {{slot:Periodo|7 días|3 días,7 días,30 días}}: lo poco que importa, quién lo hizo y lo que parezca raro. Solo lectura.",
      ],
      tour: [
        "Enséñame el espacio",
        "Explica este espacio a alguien nuevo: para qué sirve, las carpetas y tablas principales y por dónde empezar. Solo lectura.",
      ],
      save: [
        "Guardar algo aquí",
        "Te daré un archivo, un enlace o un texto. Busca dónde encaja en este espacio, dime el lugar y guárdalo ahí.",
      ],
    },
    inbox: {
      sort: [
        "Ordenar mi bandeja",
        "Separa lo que me espera en tres grupos: decidir hoy, puede esperar, solo para saberlo. Di por qué en pocas palabras. Solo lectura.",
      ],
      explain: [
        "Explicar los cambios por revisar",
        "De cada cambio que espera mi revisión, dime con palabras sencillas qué sería distinto, quién lo propuso y qué riesgo tiene. No apruebes ni rechaces ninguno.",
      ],
      oneByOne: [
        "Verlo conmigo uno a uno",
        "Repasa conmigo lo que me espera, de uno en uno: muéstralo, di qué harías y espera mi respuesta antes del siguiente. Haz solo lo que yo responda.",
      ],
      broken: [
        "Averiguar qué falló",
        "Mira las automatizaciones que fallaron o se pararon. Dime qué debía hacer cada una, por qué se paró y cómo arreglarla. No cambies nada todavía.",
      ],
    },
    "change-requests": {
      sort: [
        "Clasificar lo que está abierto",
        "Separa las solicitudes de cambio abiertas en tres grupos: se pueden aprobar sin riesgo, hay que mirarlas mejor, ya no están al día. Una frase sencilla para cada una. No apruebes ni rechaces ninguna.",
      ],
      together: [
        "Revisarlas conmigo",
        "Repasa conmigo las solicitudes de cambio abiertas, de una en una: qué sería distinto, qué harías y por qué. Espera mi respuesta antes de la siguiente y haz solo lo que yo responda.",
      ],
      stuck: [
        "Encontrar lo que está parado",
        "Busca las solicitudes de cambio que llevan más tiempo esperando o que nadie revisa. Di para qué es cada una, quién debería decidir y si todavía encaja con el contenido actual. Solo lectura.",
      ],
      recent: [
        "Contarme qué se fusionó",
        "Enumera lo que se fusionó en los últimos {{slot:Periodo|7 días|3 días,7 días,30 días}}: qué es distinto ahora, quién lo propuso y quién lo aprobó. Señala lo que parezca raro. Solo lectura.",
      ],
    },
    comments: {
      answer: [
        "Responder lo que me espera",
        "Para cada comentario que espera mi respuesta, lee el contenido del que trata y escribe un borrador corto. Enséñame todos los borradores y publica solo los que yo acepte.",
      ],
      open: [
        "Ver lo que falta resolver",
        "Enumera las conversaciones sin resolver, primero las más antiguas: cuál es la pregunta, quién tiene que responder y desde cuándo. Solo lectura.",
      ],
      decided: [
        "Reunir lo que se decidió",
        "Lee las conversaciones de los últimos {{slot:Periodo|7 días|3 días,7 días,30 días}} y enumera qué se decidió y quién lo decidió, con un enlace a cada una. Pon aparte lo que sigue sin decidirse. Solo lectura.",
      ],
      close: [
        "Cerrar lo que ya está claro",
        "Busca las conversaciones sin resolver cuya pregunta ya tiene respuesta. Di por qué crees que cada una está cerrada y márcala como resuelta solo cuando diga que sí.",
      ],
    },
    "change-request": {
      explain: [
        "Explicar este cambio",
        "Dime con palabras sencillas qué sería distinto después de este cambio. No lo apruebes ni lo rechaces.",
      ],
      check: [
        "Buscar problemas",
        "Revisa este cambio antes de que yo decida: valores erróneos o que faltan, cosas borradas por error, lo que no encaje con el resto. Di qué has comprobado. No lo apruebes ni lo rechaces.",
      ],
      revise: [
        "Mejorar el borrador",
        "Pregúntame qué debería ser distinto, actualiza esta misma propuesta en lugar de crear otra y enséñame el resultado.",
      ],
      question: [
        "Preguntar a quien lo propuso",
        "Ayúdame a hacerle una pregunta a quien propuso este cambio. Enséñame primero el texto y, si digo que sí, publícalo aquí como comentario.",
      ],
    },
    tasks: {
      week: [
        "Planificar mi semana",
        "Lista mis tareas abiertas, las que vencen antes primero, y propón qué hacer cada día de esta semana. Señala lo atrasado y lo que espera a otra persona. Solo lectura.",
      ],
      ask: [
        "Pedir algo a un compañero",
        "Quiero pedirle algo a alguien. Si no he dicho a quién, qué y para cuándo, pregúntamelo de una vez. Pon la tarea en el contenido del que trata, enséñamela y envíala solo cuando diga que sí.",
      ],
      chase: [
        "Seguir lo que he pedido",
        "Busca lo que he pedido a otros y va con retraso o sin noticias. Escribe un recordatorio amable para cada uno y envíalos solo cuando diga que sí.",
      ],
      take: [
        "Buscar algo que pueda asumir",
        "Mira las tareas que nadie tiene todavía, propón las que me encajan y di por qué. Toma una solo cuando yo la elija.",
      ],
    },
    task: {
      explain: [
        "Explicar esta tarea",
        "Dime con palabras sencillas qué se pide, quién, para cuándo y cuándo cuenta como hecha. Abre el contenido al que apunta y di qué falta. Solo lectura.",
      ],
      prepare: [
        "Haz lo que puedas por mí",
        "Prepara todo lo que puedas de esta tarea y déjalo como borrador. Dime qué está listo y qué me queda a mí, y termina la tarea solo cuando diga que sí.",
      ],
      reply: [
        "Escribir una respuesta",
        "Lee la conversación de esta tarea y redacta una respuesta por mí. Enséñame primero el texto y publícalo cuando diga que sí.",
      ],
      check: [
        "Comprobar si está hecha",
        "Compara cómo está todo ahora con lo que esta tarea considera hecho. Dime punto por punto qué se cumple y qué no. No termines la tarea todavía.",
      ],
    },
    "task-group": {
      status: [
        "Ver cómo van",
        "Dime quién ha terminado, quién no y qué está atascado. Solo lectura.",
      ],
      remind: [
        "Recordárselo a los que faltan",
        "Escribe un recordatorio corto para quienes no han terminado y envíalo solo cuando diga que sí.",
      ],
    },
    person: {
      busy: [
        "Ver en qué trabaja",
        "Dime qué tareas pendientes tiene esta persona, cuál vence primero y qué ha cambiado hace poco. Solo lectura.",
      ],
      ask: [
        "Pedirle algo",
        "Te diré qué necesito de esta persona. Escríbelo como una tarea con fecha y con lo que cuenta como hecho, enséñamela y envíala solo cuando diga que sí.",
      ],
    },
    "personal-tasks": {
      add: [
        "Apúntame algo",
        "Te diré qué tengo que recordar. Apúntalo como tarea personal con el día correcto y confírmamelo.",
      ],
      week: [
        "Planificar mi semana",
        "Junta mis tareas personales con las que me han dado otros y propón qué hacer cada día de esta semana. Solo lectura.",
      ],
      tidy: [
        "Limpiar las antiguas",
        "Repasa mis tareas personales atrasadas o que parecen hechas. Pregúntame por todas de una vez y termínalas o cámbialas de día según responda.",
      ],
    },
    assets: {
      find: [
        "Buscar un archivo",
        "Busco un archivo. Pregúntame qué recuerdo de él, busca en los nombres y en el texto de dentro, y enséñame los que más se parecen con su enlace. Solo lectura.",
      ],
      unused: [
        "Ver qué ocupa más",
        "Lista los archivos más grandes y los que no usa nadie. No borres ninguno.",
      ],
    },
    asset: {
      read: [
        "Dime qué contiene",
        "Lee este archivo y dame lo principal, con la página o la línea cuando ayude. Si no se puede leer el texto, dilo. Solo lectura.",
      ],
      where: [
        "Ver dónde se usa",
        "Dime qué páginas y registros usan este archivo y a qué afectaría cambiarlo o borrarlo. Solo lectura.",
      ],
      records: [
        "Convertirlo en registros",
        "Saca las filas útiles de este archivo. Enséñame una muestra y la tabla donde irían, y añádelas cuando diga que sí.",
      ],
    },
    agents: {
      choose: [
        "Elegir el agente adecuado",
        "Pregúntame qué quiero hacer si no lo he dicho, y dime cuál de los agentes de aquí encaja y por qué. Solo lectura.",
      ],
      ask: [
        "Encargar algo a un agente",
        "Quiero que uno de los agentes de aquí haga algo. Ayúdame a redactarlo, enséñame el texto, envíalo cuando diga que sí y cuéntame qué responde.",
      ],
    },
    agent: {
      use: [
        "Qué puede hacer por mí",
        "Dime para qué sirve este agente, si está listo para usarse y tres cosas que podría pedirle aquí. Solo lectura.",
      ],
      ask: [
        "Darle un encargo",
        "Ayúdame a redactar una petición para este agente, enséñame el texto, envíalo cuando diga que sí y cuéntame qué responde.",
      ],
    },
    templates: {
      choose: [
        "Buscar una plantilla para mí",
        "Pregúntame de una vez qué necesito y propón hasta tres plantillas, con lo que me da cada una. No instales nada todavía.",
      ],
      install: [
        "Elegir una y dejarla lista",
        "Ayúdame a elegir una plantilla, instálala cuando diga que sí y cambia el contenido de ejemplo por el mío.",
      ],
    },
    template: {
      explain: [
        "Qué obtengo",
        "Dime con palabras sencillas qué añade esta plantilla, para quién es y qué tendría que rellenar. No la instales todavía.",
      ],
      install: [
        "Instalarla y adaptarla",
        "Pregúntame lo que necesites saber, instala esta plantilla y cambia el contenido de ejemplo por el mío.",
      ],
    },
    search: {
      answer: [
        "Responder con este espacio",
        "Responde a mi pregunta con lo que está escrito en este espacio y un enlace a cada fuente. Si no está aquí, dilo en vez de adivinar. ¿Aún no hay pregunta? Pídemela.",
      ],
      collect: [
        "Reunir todo sobre un tema",
        "Busca todo lo que hay aquí sobre un tema: páginas, registros, archivos y comentarios. Agrúpalo, lo más nuevo primero, con enlaces. ¿Aún no hay tema? Pregúntamelo. Solo lectura.",
      ],
    },
    playbooks: {
      list: [
        "Qué puedo pedir aquí",
        "Lista las habilidades y los prompts guardados de este espacio con palabras sencillas: qué hace cada uno y cuándo usarlo. Solo lectura.",
      ],
      make: [
        "Guardar lo que hago a menudo",
        "Te describiré algo que hago una y otra vez. Acuerda conmigo un nombre y los pasos, guárdalo aquí como habilidad y pruébalo una vez.",
      ],
      review: [
        "Ver cuáles están anticuadas",
        "Lee las habilidades de aquí. Señala los pasos que ya no encajan con el espacio y las que hacen lo mismo. Propón arreglos, pero no cambies nada todavía.",
      ],
    },
    activity: {
      summary: [
        "Resumir lo ocurrido",
        "Resume lo que cambió en los últimos {{slot:Periodo|7 días|2 días,7 días,30 días}}: quién hizo qué, por tema, lo más importante primero. Solo lectura.",
      ],
      agents: [
        "Ver qué hicieron los agentes",
        "Lista lo que cambiaron los agentes en los últimos {{slot:Periodo|7 días|2 días,7 días,30 días}}: para quién, qué, y si parece correcto. Solo lectura.",
      ],
      undo: [
        "Encontrar un cambio y deshacerlo",
        "Algo de aquí ya no es como era. Pregúntame qué, averigua quién lo cambió y cuándo, enséñame el antes y el después, y déjalo como estaba cuando diga que sí.",
      ],
    },
    schedules: {
      explain: [
        "Explicar qué se ejecuta solo",
        "Lista lo que se ejecuta solo en este espacio: qué hace, cada cuánto, cuándo toca y si la última vez funcionó. Solo lectura.",
      ],
      create: [
        "Programar algo periódico",
        "Quiero que algo se haga cada cierto tiempo. Acuerda conmigo qué, cada cuánto y quién recibe el resultado, déjalo programado y dime cuándo se ejecuta por primera vez.",
      ],
      fix: [
        "Arreglar lo que falló",
        "Busca las programaciones que fallaron o se saltaron, dime por qué y arréglalas cuando diga que sí.",
      ],
    },
    archived: {
      restore: [
        "Recuperar algo",
        "Busco algo que se borró. Pregúntame qué, encuéntralo, enséñame qué volvería con ello y restáuralo cuando diga que sí.",
      ],
      review: [
        "Ver qué se borró",
        "Lista lo que se borró hace poco y quién lo hizo, y señala lo que parezca un error. No restaures ni borres nada.",
      ],
    },
    graph: {
      explain: [
        "Explicar las conexiones",
        "Dime con palabras sencillas cómo se conectan las tablas de este espacio y cuáles usan más las demás. Solo lectura.",
      ],
      loose: [
        "Buscar cabos sueltos",
        "Busca las tablas a las que nada enlaza pero que deberían estar conectadas, y propón con cuáles. No cambies nada todavía.",
      ],
    },
    apps: {
      list: [
        "Para qué son estas apps",
        "Dime qué hace cada app de aquí, quién la usaría y con qué tablas trabaja. Solo lectura.",
      ],
      build: [
        "Crear una app",
        "Quiero una app pequeña sobre nuestro contenido. Pregúntame quién la usa y para qué, enséñame primero un plan y luego créala.",
      ],
    },
    "embed-links": {
      review: [
        "Revisar los enlaces incrustados",
        "Lista todos los enlaces incrustados: qué muestran, quién los creó y cuándo terminan. Señala los que enseñan algo privado o ya no hacen falta. No cambies ninguno.",
      ],
      create: [
        "Crear un enlace incrustado",
        "Crea un enlace incrustado de solo lectura para algo de este espacio. Pregúntame para qué y por cuánto tiempo, y dame el enlace.",
      ],
      revoke: [
        "Desactivar los antiguos",
        "Busca los enlaces incrustados que ya no necesitamos, enséñame la lista y desactívalos cuando diga que sí.",
      ],
    },
    shared: {
      review: [
        "Revisar qué es público",
        "Lista todo lo de este espacio que puede abrir gente de fuera. Señala lo que quizá no debería: datos personales, precios, borradores. No cambies nada.",
      ],
      close: [
        "Dejar de compartir algo",
        "Enséñame lo que está compartido públicamente y pregúntame qué cerrar. Cierra eso y deja el resto como está.",
      ],
    },
    insights: {
      explain: [
        "Explicar cómo vamos",
        "Mira los cambios y la actividad de los últimos {{slot:Periodo|30 días|7 días,30 días,90 días}} y dime con palabras sencillas: si hacemos más o menos que antes, qué personas y agentes hicieron más y qué lleva demasiado esperando. Solo lectura.",
      ],
    },
    spaces: {
      waiting: [
        "Revisar todos mis espacios",
        "Recorre los espacios a los que pertenezco y dime dónde me espera algo, lo más urgente primero. Solo lectura.",
      ],
      create: [
        "Preparar un espacio nuevo",
        "Ayúdame a preparar un espacio nuevo. Acuerda conmigo el nombre y para qué es, créalo y propón carpetas para empezar.",
      ],
    },
    "settings-space-instructions": {
      write: [
        "Escribirlas conmigo",
        "Mira primero el espacio y ayúdame a escribir lo que los agentes deben saber aquí: dónde está cada cosa, qué hacer y qué no hacer nunca. Enséñame el texto y guárdalo cuando diga que sí.",
      ],
      check: [
        "Revisarlas",
        "Lee estas instrucciones y dime qué no está claro, está anticuado o no encaja con el espacio. Propón un texto mejor, pero no guardes nada todavía.",
      ],
    },
    "settings-space-integrations": {
      connect: [
        "Conectar un servicio",
        "Quiero que los agentes de aquí usen otro servicio. Dime qué se puede conectar, dame el enlace para iniciar sesión y comprueba después que funciona. No me pidas nunca una contraseña.",
      ],
      use: [
        "Qué puedo hacer con ellos",
        "Dime qué servicios están conectados, si siguen funcionando y tres cosas útiles que podrías hacer con ellos aquí. Solo lectura.",
      ],
    },
    "settings-webhooks": {
      create: [
        "Avisar a otro sistema",
        "Quiero que otro sistema se entere cuando pase algo aquí. Pregúntame qué eventos y a qué dirección, configúralo, envía una prueba y dime el resultado.",
      ],
      check: [
        "Averiguar por qué falla uno",
        "Mira los envíos recientes de estos webhooks. Dime cuáles fallaron, por qué y cómo arreglarlo. No cambies nada todavía.",
      ],
    },
    "settings-people": {
      invite: [
        "Invitar a alguien",
        "Invita a alguien a este espacio. Pregúntame su correo y qué podrá hacer, confírmamelo y envíala cuando diga que sí.",
      ],
      pending: [
        "Ver quién falta por entrar",
        "Lista las invitaciones abiertas, los enlaces de invitación y las solicitudes de acceso, y señala las antiguas. No cambies ninguna.",
      ],
    },
    "settings-permissions": {
      review: [
        "Ver quién puede hacer qué",
        "Dime con palabras sencillas qué pueden hacer y ver los miembros de este espacio de forma predeterminada y en qué contenido alguien tiene más acceso. Señala lo que parezca demasiado abierto. No cambies nada.",
      ],
      change: [
        "Cambiar lo que pueden hacer los miembros",
        "Cambia lo que los miembros de este espacio pueden hacer de forma predeterminada: escribir, solo proponer cambios o solo leer. Pregúntame cuál, dime qué dejarán de poder hacer y cámbialo cuando te diga que sí.",
      ],
    },
    "settings-billing": {
      explain: [
        "Explicar nuestro plan",
        "Dime qué plan tiene este espacio, qué incluye, cuánto se ha usado y cuándo termina o se renueva. Avísame si estamos cerca de un límite. No compres ni cambies nada.",
      ],
    },
  },
};

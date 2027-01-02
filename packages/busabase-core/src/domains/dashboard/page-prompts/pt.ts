import type { PagePromptCopy } from "./catalog";

export const copy: PagePromptCopy = {
  intro:
    "Copie um destes pedidos para o seu agente. Ele leva o endereço desta página, então o agente sabe onde trabalhar.",
  lead: "Siga este endereço para trabalhar com {what} do {product}:",
  page: "a página “{page}”",
  things: {
    "change-request": "esta solicitação de alteração",
    task: "esta tarefa",
    "task-group": "estas tarefas, pedidas de uma vez",
    person: "a página deste membro",
    "personal-tasks": "as minhas tarefas pessoais",
    asset: "este arquivo",
    agent: "este agente",
    template: "este modelo",
    insights: "os números de atividade deste espaço",
    spaces: "os espaços de que faço parte",
    "settings-space-instructions": "as instruções que este espaço dá aos agentes",
    "settings-space-integrations": "os serviços externos conectados a este espaço",
    "settings-webhooks": "os webhooks deste espaço",
    "settings-people": "os membros deste espaço",
    "settings-permissions": "o que os membros deste espaço podem fazer e ver",
    "settings-billing": "o plano deste espaço",
  },
  titled: {
    "change-request": "a solicitação de alteração “{title}”",
    task: "a tarefa “{title}”",
    asset: "o arquivo “{title}”",
    person: "a página do membro “{title}”",
  },
  prompts: {
    home: {
      needsMe: [
        "Ver o que espera por mim",
        "Veja tudo o que espera por mim aqui, o mais urgente primeiro. Uma frase simples para cada item: o que é, quem está esperando e até quando. Só me conte, não faça nada ainda.",
      ],
      catchUp: [
        "Me atualize",
        "Conte o que mudou neste espaço nos últimos {{slot:Período|7 dias|3 dias,7 dias,30 dias}}: as poucas coisas que importam, quem fez e o que parece errado. Somente leitura.",
      ],
      tour: [
        "Me apresente o espaço",
        "Explique este espaço para alguém novo: para que serve, as principais pastas e tabelas e por onde começar. Somente leitura.",
      ],
      save: [
        "Salvar algo aqui",
        "Vou te dar um arquivo, um link ou um texto. Encontre onde ele se encaixa neste espaço, diga o lugar e salve lá.",
      ],
    },
    inbox: {
      sort: [
        "Organizar minha caixa",
        "Separe o que espera por mim em três grupos: decidir hoje, pode esperar, só para saber. Diga o motivo em poucas palavras. Somente leitura.",
      ],
      explain: [
        "Explicar as alterações a revisar",
        "Para cada alteração que espera minha revisão, diga em palavras simples o que ficaria diferente, quem propôs e o que é arriscado. Não aprove nem rejeite nenhuma.",
      ],
      oneByOne: [
        "Ver comigo um por um",
        "Passe comigo pelo que espera por mim, um de cada vez: mostre, diga o que você faria e espere minha resposta antes do próximo. Faça só o que eu responder.",
      ],
      broken: [
        "Descobrir o que falhou",
        "Veja as automações que falharam ou pararam. Diga o que cada uma deveria fazer, por que parou e como corrigir. Não mude nada ainda.",
      ],
    },
    "change-requests": {
      sort: [
        "Separar o que está aberto",
        "Separe os Change Requests abertos em três grupos: pode aprovar sem risco, precisa olhar melhor, já está desatualizado. Uma frase simples para cada um. Não aprove nem rejeite nenhum.",
      ],
      together: [
        "Revisar comigo um por um",
        "Passe comigo pelos Change Requests abertos, um de cada vez: o que ficaria diferente, o que você faria e por quê. Espere minha resposta antes do próximo e faça só o que eu responder.",
      ],
      stuck: [
        "Encontrar o que está parado",
        "Encontre os Change Requests que esperam há mais tempo ou que ninguém revisa. Diga para que serve cada um, quem deveria decidir e se ainda combina com o conteúdo atual. Somente leitura.",
      ],
      recent: [
        "Dizer o que foi mesclado",
        "Liste o que foi mesclado nos últimos {{slot:Período|7 dias|3 dias,7 dias,30 dias}}: o que mudou, quem propôs e quem aprovou. Aponte o que parecer errado. Somente leitura.",
      ],
    },
    comments: {
      answer: [
        "Responder ao que espera por mim",
        "Para cada comentário que espera minha resposta, leia o conteúdo a que se refere e escreva um rascunho curto. Mostre todos os rascunhos e publique só os que eu aceitar.",
      ],
      open: [
        "Ver o que falta resolver",
        "Liste as conversas não resolvidas, as mais antigas primeiro: qual é a pergunta, quem precisa responder e desde quando. Somente leitura.",
      ],
      decided: [
        "Reunir o que foi decidido",
        "Leia as conversas dos últimos {{slot:Período|7 dias|3 dias,7 dias,30 dias}} e liste o que foi decidido e por quem, com um link para cada uma. Deixe à parte o que ainda não foi decidido. Somente leitura.",
      ],
      close: [
        "Encerrar o que já está claro",
        "Encontre as conversas não resolvidas cuja pergunta já tem resposta. Diga por que cada uma está resolvida e marque como resolvida só depois que eu disser sim.",
      ],
    },
    "change-request": {
      explain: [
        "Explicar esta alteração",
        "Diga em palavras simples o que ficaria diferente depois desta alteração. Não aprove nem rejeite.",
      ],
      check: [
        "Procurar problemas",
        "Confira esta alteração antes de eu decidir: valores errados ou faltando, coisas removidas por engano, o que não combina com o resto. Diga o que você conferiu. Não aprove nem rejeite.",
      ],
      revise: [
        "Melhorar o rascunho",
        "Pergunte o que deveria ser diferente, atualize esta mesma proposta em vez de criar outra e me mostre o resultado.",
      ],
      question: [
        "Perguntar a quem propôs",
        "Me ajude a fazer uma pergunta a quem propôs esta alteração. Mostre o texto primeiro e, quando eu disser sim, publique aqui como comentário.",
      ],
    },
    tasks: {
      week: [
        "Planejar minha semana",
        "Liste minhas tarefas abertas, as que vencem antes primeiro, e sugira o que fazer em cada dia desta semana. Aponte o que está atrasado e o que espera por outra pessoa. Somente leitura.",
      ],
      ask: [
        "Pedir algo a um colega",
        "Quero pedir algo a alguém. Se eu não disse quem, o quê e até quando, pergunte de uma vez. Coloque a tarefa no conteúdo de que ela trata, me mostre e envie só depois que eu disser sim.",
      ],
      chase: [
        "Acompanhar o que pedi",
        "Encontre o que pedi a outros e está atrasado ou sem notícias. Escreva um lembrete gentil para cada um e envie só depois que eu disser sim.",
      ],
      take: [
        "Achar algo que eu possa assumir",
        "Veja as tarefas que ninguém pegou ainda, sugira as que combinam comigo e diga por quê. Pegue uma só depois que eu escolher.",
      ],
    },
    task: {
      explain: [
        "Explicar esta tarefa",
        "Diga em palavras simples o que é pedido, por quem, até quando e quando conta como concluída. Abra o conteúdo que ela aponta e diga o que ainda falta. Somente leitura.",
      ],
      prepare: [
        "Faça o que puder por mim",
        "Prepare o máximo que puder desta tarefa e deixe como rascunho. Diga o que está pronto e o que falta para mim, e conclua a tarefa só depois que eu disser sim.",
      ],
      reply: [
        "Escrever uma resposta",
        "Leia a conversa desta tarefa e escreva uma resposta por mim. Mostre o texto primeiro e publique quando eu disser sim.",
      ],
      check: [
        "Conferir se está concluída",
        "Compare como tudo está agora com o que esta tarefa considera concluído. Diga ponto por ponto o que foi cumprido e o que não foi. Não conclua a tarefa ainda.",
      ],
    },
    "task-group": {
      status: [
        "Ver como estão indo",
        "Diga quem terminou, quem não terminou e o que está travado. Somente leitura.",
      ],
      remind: [
        "Lembrar quem falta",
        "Escreva um lembrete curto para quem ainda não terminou e envie só depois que eu disser sim.",
      ],
    },
    person: {
      busy: [
        "Ver em que essa pessoa trabalha",
        "Diga quais tarefas abertas esta pessoa tem, qual vence primeiro e o que ela alterou recentemente. Somente leitura.",
      ],
      ask: [
        "Pedir algo a essa pessoa",
        "Vou dizer o que preciso desta pessoa. Escreva como uma tarefa com data e com o que conta como concluído, mostre para mim e envie só depois que eu disser sim.",
      ],
    },
    "personal-tasks": {
      add: [
        "Anote algo para mim",
        "Vou dizer o que preciso lembrar. Anote como tarefa pessoal com o dia certo e confirme comigo.",
      ],
      week: [
        "Planejar minha semana",
        "Junte minhas tarefas pessoais com as que outros me deram e sugira o que fazer em cada dia desta semana. Somente leitura.",
      ],
      tidy: [
        "Limpar as antigas",
        "Veja minhas tarefas pessoais atrasadas ou que parecem concluídas. Pergunte sobre todas de uma vez e conclua ou mude o dia conforme eu responder.",
      ],
    },
    assets: {
      find: [
        "Encontrar um arquivo",
        "Estou procurando um arquivo. Pergunte o que eu lembro dele, busque nos nomes e no texto de dentro e me mostre os mais parecidos com links. Somente leitura.",
      ],
      unused: [
        "Ver o que ocupa espaço",
        "Liste os maiores arquivos e os que nada usa. Não exclua nenhum.",
      ],
    },
    asset: {
      read: [
        "Diga o que tem nele",
        "Leia este arquivo e me dê os pontos principais, com a página ou a linha quando ajudar. Se não der para ler o texto, avise. Somente leitura.",
      ],
      where: [
        "Ver onde é usado",
        "Diga quais páginas e registros usam este arquivo e o que seria afetado se ele fosse trocado ou excluído. Somente leitura.",
      ],
      records: [
        "Transformar em registros",
        "Extraia as linhas úteis deste arquivo. Mostre uma amostra e a tabela em que entrariam, e adicione depois que eu disser sim.",
      ],
    },
    agents: {
      choose: [
        "Escolher o agente certo",
        "Pergunte o que eu quero fazer, se eu ainda não disse, e diga qual dos agentes daqui combina e por quê. Somente leitura.",
      ],
      ask: [
        "Passar algo a um agente",
        "Quero que um dos agentes daqui faça algo. Me ajude a escrever, mostre o texto, envie depois que eu disser sim e conte o que voltou.",
      ],
    },
    agent: {
      use: [
        "O que ele pode fazer por mim",
        "Diga para que este agente é bom, se está pronto para usar e três coisas que eu poderia pedir a ele aqui. Somente leitura.",
      ],
      ask: [
        "Dar uma tarefa a ele",
        "Me ajude a escrever um pedido para este agente, mostre o texto, envie depois que eu disser sim e conte o que voltou.",
      ],
    },
    templates: {
      choose: [
        "Achar um modelo para mim",
        "Pergunte de uma vez do que eu preciso e sugira até três modelos, com o que cada um me dá. Não instale nada ainda.",
      ],
      install: [
        "Escolher um e deixar pronto",
        "Me ajude a escolher um modelo, instale depois que eu disser sim e troque o conteúdo de exemplo pelo meu.",
      ],
    },
    template: {
      explain: [
        "O que eu recebo",
        "Diga em palavras simples o que este modelo adiciona, para quem é e o que eu teria de preencher. Não instale ainda.",
      ],
      install: [
        "Instalar e adaptar para mim",
        "Pergunte o que você precisa saber, instale este modelo e troque o conteúdo de exemplo pelo meu.",
      ],
    },
    search: {
      answer: [
        "Responder com este espaço",
        "Responda à minha pergunta com o que está escrito neste espaço e um link para cada fonte. Se não estiver aqui, diga em vez de adivinhar. Ainda sem pergunta? Peça para mim.",
      ],
      collect: [
        "Reunir tudo sobre um tema",
        "Encontre tudo o que há aqui sobre um tema: páginas, registros, arquivos e comentários. Agrupe, o mais novo primeiro, com links. Ainda sem tema? Pergunte. Somente leitura.",
      ],
    },
    playbooks: {
      list: [
        "O que posso pedir aqui",
        "Liste as habilidades e os prompts salvos deste espaço em palavras simples: o que cada um faz e quando usar. Somente leitura.",
      ],
      make: [
        "Salvar o que faço sempre",
        "Vou descrever algo que faço repetidamente. Combine comigo um nome e os passos, salve aqui como habilidade e teste uma vez.",
      ],
      review: [
        "Ver quais estão desatualizadas",
        "Leia as habilidades daqui. Aponte passos que não combinam mais com o espaço e as que fazem a mesma coisa. Sugira correções, mas não mude nada ainda.",
      ],
    },
    activity: {
      summary: [
        "Resumir o que aconteceu",
        "Resuma o que mudou nos últimos {{slot:Período|7 dias|2 dias,7 dias,30 dias}}: quem fez o quê, por tema, o mais importante primeiro. Somente leitura.",
      ],
      agents: [
        "Ver o que os agentes fizeram",
        "Liste o que os agentes mudaram nos últimos {{slot:Período|7 dias|2 dias,7 dias,30 dias}}: para quem, o quê e se parece certo. Somente leitura.",
      ],
      undo: [
        "Achar uma alteração e desfazer",
        "Algo aqui não está como antes. Pergunte o quê, descubra quem mudou e quando, mostre o antes e o depois e volte ao que era depois que eu disser sim.",
      ],
    },
    schedules: {
      explain: [
        "Explicar o que roda sozinho",
        "Liste o que roda sozinho neste espaço: o que faz, com que frequência, quando é a próxima vez e se a última funcionou. Somente leitura.",
      ],
      create: [
        "Agendar algo regular",
        "Quero que algo seja feito com regularidade. Combine comigo o quê, com que frequência e quem recebe o resultado, configure e diga quando roda pela primeira vez.",
      ],
      fix: [
        "Corrigir o que falhou",
        "Encontre os agendamentos que falharam ou foram pulados, diga por quê e corrija depois que eu disser sim.",
      ],
    },
    archived: {
      restore: [
        "Trazer algo de volta",
        "Procuro algo que foi excluído. Pergunte o quê, encontre, mostre o que voltaria junto e restaure depois que eu disser sim.",
      ],
      review: [
        "Ver o que foi excluído",
        "Liste o que foi excluído recentemente e por quem, e aponte o que parece engano. Não restaure nem exclua nada.",
      ],
    },
    graph: {
      explain: [
        "Explicar as conexões",
        "Diga em palavras simples como as tabelas deste espaço se conectam e quais as outras mais usam. Somente leitura.",
      ],
      loose: [
        "Achar pontas soltas",
        "Encontre as tabelas que nada aponta mas que deveriam estar conectadas, e sugira com quais. Não mude nada ainda.",
      ],
    },
    apps: {
      list: [
        "Para que servem estes apps",
        "Diga o que cada app daqui faz, quem usaria e com quais tabelas trabalha. Somente leitura.",
      ],
      build: [
        "Criar um app",
        "Quero um app pequeno sobre o nosso conteúdo. Pergunte quem usa e para quê, mostre um plano primeiro e depois crie.",
      ],
    },
    "embed-links": {
      review: [
        "Conferir os links de incorporação",
        "Liste todos os links de incorporação: o que mostram, quem criou e quando terminam. Aponte os que mostram algo privado ou não são mais necessários. Não mude nenhum.",
      ],
      create: [
        "Criar um link de incorporação",
        "Crie um link de incorporação somente leitura para algo deste espaço. Pergunte para o quê e por quanto tempo, e me dê o link.",
      ],
      revoke: [
        "Desativar os antigos",
        "Encontre os links de incorporação de que não precisamos mais, mostre a lista e desative depois que eu disser sim.",
      ],
    },
    shared: {
      review: [
        "Conferir o que é público",
        "Liste tudo neste espaço que pessoas de fora podem abrir. Aponte o que talvez não devesse: dados pessoais, preços, rascunhos. Não mude nada.",
      ],
      close: [
        "Parar de compartilhar algo",
        "Mostre o que está compartilhado publicamente e pergunte o que fechar. Feche só isso e deixe o resto como está.",
      ],
    },
    insights: {
      explain: [
        "Explicar como estamos",
        "Veja as alterações e a atividade dos últimos {{slot:Período|30 dias|7 dias,30 dias,90 dias}} e diga em palavras simples: se fazemos mais ou menos que antes, quais pessoas e agentes fizeram mais e o que espera há tempo demais. Somente leitura.",
      ],
    },
    spaces: {
      waiting: [
        "Conferir todos os meus espaços",
        "Passe pelos espaços de que faço parte e diga onde algo espera por mim, o mais urgente primeiro. Somente leitura.",
      ],
      create: [
        "Montar um novo espaço",
        "Me ajude a montar um novo espaço. Combine comigo o nome e para que serve, crie e sugira pastas para começar.",
      ],
    },
    "settings-space-instructions": {
      write: [
        "Escrever comigo",
        "Veja o espaço primeiro e me ajude a escrever o que os agentes devem saber aqui: onde fica cada coisa, o que fazer e o que nunca fazer. Mostre o texto e salve depois que eu disser sim.",
      ],
      check: [
        "Conferir",
        "Leia estas instruções e diga o que está confuso, desatualizado ou não combina com o espaço. Sugira um texto melhor, mas não salve nada ainda.",
      ],
    },
    "settings-space-integrations": {
      connect: [
        "Conectar um serviço",
        "Quero que os agentes daqui usem outro serviço. Mostre o que dá para conectar, me dê o link para entrar e confira depois se funciona. Nunca me peça uma senha.",
      ],
      use: [
        "O que posso fazer com eles",
        "Diga quais serviços estão conectados, se ainda funcionam e três coisas úteis que você poderia fazer com eles aqui. Somente leitura.",
      ],
    },
    "settings-webhooks": {
      create: [
        "Avisar outro sistema",
        "Quero que outro sistema saiba quando algo acontecer aqui. Pergunte quais eventos e para qual endereço, configure, envie um teste e diga o resultado.",
      ],
      check: [
        "Descobrir por que um falha",
        "Veja os envios recentes destes webhooks. Diga quais falharam, por quê e como corrigir. Não mude nada ainda.",
      ],
    },
    "settings-people": {
      invite: [
        "Convidar alguém",
        "Convide alguém para este espaço. Pergunte o e-mail e o que a pessoa poderá fazer, confirme comigo e envie depois que eu disser sim.",
      ],
      pending: [
        "Ver quem ainda não entrou",
        "Liste os convites abertos, os links de convite e os pedidos de entrada, e aponte os antigos. Não mude nenhum.",
      ],
    },
    "settings-permissions": {
      review: [
        "Ver quem pode fazer o quê",
        "Diga em palavras simples o que os membros deste espaço podem fazer e ver por padrão e em quais conteúdos alguém tem mais acesso. Aponte o que parecer aberto demais. Não altere nada.",
      ],
      change: [
        "Mudar o que os membros podem fazer",
        "Mude o que os membros deste espaço podem fazer por padrão: gravar, só propor alterações ou só ler. Pergunte qual eu quero, diga o que eles deixarão de poder fazer e mude depois que eu disser sim.",
      ],
    },
    "settings-billing": {
      explain: [
        "Explicar nosso plano",
        "Diga qual é o plano deste espaço, o que inclui, quanto já foi usado e quando termina ou renova. Avise se estivermos perto de um limite. Não compre nem mude nada.",
      ],
    },
  },
};

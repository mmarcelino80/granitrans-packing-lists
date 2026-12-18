# Leitura das três guias do ensaio v0.4.0

Este serviço de ensaio usa uma origem HTTPS exclusiva e uma aplicação Cloudflare Access própria. A sinalização da câmara, a leitura do ensaio e a leitura de produção mantêm endereços distintos. O catálogo é consultado pelo computador. A pré-visualização não inicia pedidos de leitura.

## Compilação e testes locais

Na raiz da cópia da PR, com as dependências fixadas em `worker/package-lock.json` já instaladas, executar em PowerShell

```powershell
node --test remote/trial/worker.test.mjs extraction-client.test.mjs worker/extraction.test.mjs worker/parallel.test.mjs
npm --prefix worker run test:runtime
node remote/trial/build.mjs
```

O único módulo de publicação é `remote/trial/.generated/worker.mjs`, compilado localmente. Não incluir este diretório no site estático. O compilador dirige apenas a importação da segurança em `worker/index.mjs` para o adaptador de quotas do ensaio. A autenticação, o cálculo da impressão digital dos bytes, a validação e a leitura são os do projeto. Executar a entrada sem o adaptador impossibilita a reserva e a chamada ao fornecedor. Os testes usam chaves sintéticas e respostas locais.

## Configuração isolada

### Conferência de uma cópia privada

Na página temporária de ensaio completo, o fragmento `#conferencia` seleciona um modo exclusivamente local. Abrir numa janela nova e escolher em conjunto os JPEG originais, `respostas.json` e, quando existir, `proposta.json`. A página verifica os tamanhos, o SHA-256 de cada JPEG, a correspondência com cada tentativa e a estrutura das respostas. Não seleciona pastas nem importa aprovações. As fotografias e o catálogo ficam no computador. Não colocar esses ficheiros no projeto, na pasta publicada ou nos registos de diagnóstico.

A conferência mostra os tempos históricos, sem nova autenticação de leitura nem envio para análise. Uma proposta só entra na lista por confirmação manual explícita. As folhas sem resposta impedem a aprovação até serem conferidas ou excluídas de forma consciente. A origem da cópia deve ser conhecida. A verificação local deteta associações incorretas e ficheiros danificados, mas não autentica quem criou o JSON.

### Recuperação futura em estudo

O importador temporário não cria cópias automáticas. A proposta para utilização regular é guardar por ação explícita um ficheiro local versionado e cifrado. Usar AES-GCM com chave derivada de uma frase-passe pelo Web Crypto, sal e nonce novos em cada gravação e parâmetros versionados. Nunca gravar a chave nem a frase-passe. Um manifesto autenticado associa os anexos às respostas, ordem, diagnósticos permitidos, correções, rascunhos e estado das folhas. Excluir catálogo, chaves, sessões e cookies. Mostrar o tamanho total antes de guardar e verificar a nova cópia antes de substituir a anterior.

Abrir o ficheiro por escolha explícita numa origem dedicada ou numa aplicação local de confiança. Evitar dados de documentos em IndexedDB, localStorage e caches de uma origem partilhada por vários projetos do GitHub Pages. Uma vez decifrado, o conteúdo fica acessível ao código da página. Recusar cópias adulteradas, formatos incompatíveis, tamanhos excessivos e anexos sem correspondência. Reaplicar as regras do catálogo e verificar o texto, os totais e as aprovações. Uma aprovação guardada é apenas histórico. Exigir nova aprovação antes da exportação. Conservar qualquer reserva desconhecida sem reenvio automático. A perda da frase-passe impede a recuperação e os ficheiros continuam sujeitos à política de retenção do utilizador. Implementação dependente de aprovação.

### Serviços do ensaio

- Manter o endereço do Worker protegido pelo Access em todos os caminhos, sem pré-visualizações alternativas. Confirmar a mesma audiência dedicada em `/auth`, `/session-check` e `/extract`. Desativar a observabilidade. Validar que o utilizador do ensaio é o único autorizado no Access e no parâmetro privado `ALLOWED_EMAILS`.
- Definir `APP_ORIGIN` para a página de ensaio e `WORKER_ORIGIN` para este serviço de leitura. As duas origens são HTTPS diferentes em `workers.dev`, sem caminho nem barra final. A página abre a janela de autenticação quando o utilizador pede a análise. A janela transmite o ficheiro na sua própria origem depois de validar a sessão. O Worker só aceita a leitura em modo desktop.
- Usar `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` e `SESSION_SECRET` próprios do ensaio. Gerar pelo menos 32 bytes aleatórios para a assinatura da sessão. Manter `OPENAI_API_KEY` como segredo exclusivo deste Worker. Nunca a incluir no frontend, em ficheiros públicos ou nos testes. A leitura exige `EXTRACTION_ENABLED` igual a `true` e a presença de uma chave. Sem estes requisitos ou sem um dos contadores, a janela falha antes de pedir anexos. Este controlo não comprova o saldo nem as permissões da chave.
- Associar `TRIAL_LIMIT` à classe local `TrialLimit` com migração SQLite em `new_sqlite_classes`. O limite de três reservas aplica-se à totalidade do ensaio, mesmo após recarregar a aplicação ou mudar de dia. Conservar o namespace e a instância durante todo o ensaio.
- Associar `USAGE_QUOTA` à classe externa `QuotaCounter` com `script_name` do serviço de leitura da Granitrans. Os valores `QUOTA_PER_USER_DAILY` e `QUOTA_GLOBAL_DAILY` são as cadeias `25` e `50`. As tentativas aceites usam a quota diária UTC comum. Não criar uma segunda quota diária nem migrar ou publicar o serviço de produção.

## Segundo ensaio com autorização separada

O primeiro ensaio utilizou o registo original de três reservas. A segunda autorização requer a variável de ensaio `TRIAL_ROUND` com valor `2`, os três registos anteriores íntegros no mesmo objeto e um novo identificador por tentativa. A origem de produção não usa esta configuração. Não substituir nem migrar os contadores. A versão anterior do Worker continua limitada pelas reservas originais se for necessário reverter a publicação.

Por omissão, só são aceites fotografias novas. Para comparar, selecionar os JPEG originais, marcar a autorização explícita de nova análise paga e clicar em **Analisar guias**. O Worker compara as impressões digitais calculadas a partir dos bytes recebidos com o registo inicial. O modo de comparação recusa fotografias novas. Uma sessão antiga sem identificação de ensaio é recusada. Os dois modos partilham as mesmas três vagas adicionais, inclusive em pedidos simultâneos ou após mudança de dia. Uma fotografia só pode ocupar uma vaga por ensaio. Uma repetição de identificador em qualquer dos ensaios é recusada. Uma falha após a reserva não devolve a vaga. Não existe repetição automática.

Após o lote, **Guardar medições do ensaio** cria um JSON local limitado a posições, estados e números. A preparação e a transferência no telefone só existem para a Câmara Remota. A duração de envio é uma estimativa com trânsito e leitura. A primeira apresentação é aproximada por dois ciclos de desenho. O processamento interno e os contadores de tokens ficam vazios quando indisponíveis. O diagnóstico permanece na memória desta página até ser descarregado ou a janela ser fechada.

## Reservas, precisão e remoção

O contador do ensaio reserva atomicamente uma vaga por conteúdo e por identificador de tentativa. Guarda no máximo três pares de impressões digitais por ensaio, sem ficheiros, nomes ou emails. Um reenvio dos mesmos bytes no mesmo ensaio com outro nome ou uma tentativa com o mesmo identificador não volta a consumir a quota diária. Duas fotografias diferentes da mesma folha podem ter bytes diferentes e contar como duas guias.

A reserva do ensaio precede a reserva diária. Os contadores são distintos e não partilham uma transação. Por precaução, uma recusa da quota diária ou falha posterior pode ocupar uma das três vagas. Uma resposta em falta não autoriza repetição automática. Uma tentativa já reservada, incluindo uma leitura interrompida com faturação desconhecida, deve ser conferida manualmente. A mudança de versão mantém o nome do Worker, o namespace, a migração existente, os segredos e ambos os contadores.

Para desativar, fechar a rota de leitura do ensaio e retirar apenas o Worker, os seus segredos exclusivos, a sua aplicação Access e o respetivo namespace de ensaio. Preservar o contador diário externo e quaisquer políticas partilhadas. Não recriar o contador do ensaio para repetir pedidos já reservados.

## Tempos e diagnóstico do ensaio

O Worker de ensaio assinala a modalidade na verificação de sessão autenticada. O prazo inicial é de 90 segundos desde a preparação do pedido após as reservas, 105 segundos na janela de autenticação para transmitir a guia e ler a resposta, e 110 segundos na aplicação para receber o resultado da janela. A autenticação inicial tem um temporizador próprio. Mantém-se a validade máxima da sessão de 15 minutos, limitada pela expiração do Access. O cancelamento da ligação continua a interromper o pedido ao fornecedor. Estes prazos protegem contra interrupções prematuras. A velocidade real requer medição independente.

Os diagnósticos temporários de cada tentativa incluem apenas códigos conhecidos, estados HTTP, fase, estado da tentativa e durações. Um tempo indisponível fica vazio. Quando existe resposta do Worker, os tempos permitem investigar o intervalo exterior à leitura.

| Medição | Intervalo aproximado |
|---|---|
| `durationMs` | Pedido individual na aplicação, incluindo a comunicação com a janela |
| `bridgeMs` | Transmissão e receção da resposta na janela |
| `workerMs` | Tempo de execução do pedido no Worker |
| `authMs`, `readMs` | Verificação da identidade e leitura, validação e impressão digital do ficheiro |
| `quotaMs`, `prepareMs` | Reservas e preparação do pedido |
| `trialUpstreamMs` ou `upstreamMs` | Pedido ao fornecedor até à validação do resultado ou à falha no Worker |

As diferenças entre as durações incluem transporte, espera, serialização e variação dos relógios. Uma fase muito curta pode medir zero. A aplicação não deve concluir que houve timeout só pela duração. Um diagnóstico `extraction_timeout` distingue o prazo do Worker do prazo da janela (`bridge_timeout`) ou da aplicação (`client_timeout`). Uma interrupção sem resposta deixa a faturação por confirmar.

## Diagnóstico do acesso ao fornecedor

Uma resposta 401 do fornecedor na fase `upstream` chega ao desktop com HTTP 502 do Worker e `providerStatus` igual a 401. O operador já passou pelo Access. A tentativa permanece reservada e a faturação fica por verificar. Não reenviar uma fotografia para diagnosticar a autenticação.

A janela confirma o formato da credencial através de `/session-check` depois de validar a identidade e antes de pedir um anexo. Abrir diretamente `/auth` no endereço do Worker de teste permite verificar esse passo sem fotografias, reservas ou pedidos à OpenAI. A validação recusa espaços, quebras de linha, aspas, caracteres impróprios e prefixos de autenticação colados com a chave. O segredo é usado sem transformações. Um formato aceite não comprova validade ou permissões.

Para investigar um 401, verificar no projeto de ensaio a chave ativa, a associação à organização e eventuais restrições de IP. Para utilizar a API Responses é necessário acesso de escrita. Se a chave tiver sido desativada, criar uma credencial exclusiva do projeto e substituir apenas o segredo `OPENAI_API_KEY` no Worker de leitura do ensaio, diretamente no painel Cloudflare. Guardar somente o valor da chave. Não copiar chaves para comandos, ficheiros, capturas, diagnósticos ou para a PR.

O Worker classifica falhas através do estado HTTP e de um conjunto fechado de códigos técnicos. A leitura opcional de um erro JSON está limitada a 8 KiB em memória. Mensagens, identificadores e cabeçalhos do fornecedor nunca são devolvidos. A janela e a aplicação voltam a filtrar os dados antes de os apresentar ou exportar. Um erro de credencial, de organização ou de IP só recebe uma classificação específica com um código inequívoco. O estado 401 isolado fica como falha de autenticação. Um 429 pode indicar limitação de pedidos ou falta de quota. Só um código explícito de quota ou faturação justifica a segunda classificação.

## Esquema compacto e ensaios futuros

O ensaio desktop usa chaves curtas por linha e partilha as definições dos avisos e totais. O Worker valida a estrutura e repõe os nomes completos dos campos antes de interpretar dúvidas, códigos e números de guia. O índice do ficheiro e a numeração impressa das folhas são independentes. O pedido exclui áreas suplementares por linha quando a quantidade física já existe, mantendo mercadorias movimentadas em m² e totais impressos.

O teste sintético mede os bytes UTF-8 do esquema e das instruções antes e depois. Só chamadas reais autorizadas poderão quantificar tokens, precisão e latência. O modelo `gpt-6-luna`, esforço `medium`, detalhe original, limite de 12 000 tokens e `store: false` mantêm-se. O prefixo das instruções e o esquema são estáveis para permitir eventual reaproveitamento pelo fornecedor, sem configurar retenção adicional.

Num ensaio futuro autorizado, comparar primeiro a leitura compacta com a referência conferida e depois alterar um único fator por vez. Avaliar o esforço `low` separadamente de uma cópia redimensionada, conservando o original. Comparar números e folhas, códigos com zeros, quantidades e unidades, discrepâncias nas origens e destinos, referências, clientes, tratamentos, avisos e reconciliação. Rejeitar uma alternativa mais rápida que perca informação. Usar apenas os tempos individuais e do lote para comparar desempenho, sem somar pedidos paralelos nem repetir uma reserva anterior.

## Comparação isolada com low

O pacote normal mantém medium. Apenas a compilação privada com
`bundle({lowTrial})` aceita o cabeçalho 4-low. O manifesto privado associa
os três nomes ao SHA-256 de `file:` seguido do SHA-256 hexadecimal dos bytes,
e synthetic à impressão da amostra anterior. O cliente recebe em
extraction-config.mjs um objeto lowTrial separado, com SHA-256 de
`low:<nome>:<sha256>`. Usar apenas no par temporário de ensaio. Nunca
versionar os manifestos ou os pacotes resultantes.

O Worker verifica os dez registos anteriores na mesma transação que reserva
cada original uma vez. Mantêm-se as quotas diárias independentes. Em caso
de falha não apagar reservas nem repetir automaticamente. A conferência
privada inclui os campos validados antes da expansão e as projeções locais.
Contém dados comerciais e deve ficar fora do Git. As medições numéricas
são um ficheiro separado. A estimativa em USD usa por milhão 0,10 de entrada
normal, 0,01 em cache e 0,50 de saída, incluindo o raciocínio.

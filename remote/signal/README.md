## Configuração de produção

O Worker de sinalização publica apenas /phone (PHONE_ONLY) e aloja o
Durable Object Room. /pc e /pc/socket usam o domínio protegido do Worker
de leitura, que verifica Access e a lista de contas, e encaminha apenas
o upgrade interno para CAMERA_ROOM (Room no script granitrans-camera).
Não se transmitem credenciais nem imagens ao coordenador. O fluxo de
origem única descrito abaixo permanece no simulador local e nas cópias
temporárias anteriores. O pacote de produção deve manter a associação
externa CAMERA_ROOM sem alterar USAGE_QUOTA ou as migrações.

# Câmara remota · sinalização da v0.4.0

A sinalização continua separada da análise. Este diretório contém código para revisão e para um ensaio em loopback. A publicação requer autorização expressa. O ficheiro de configuração versionado não contém os parâmetros privados do Access e não permite criar sessões por si só.

## Autorização e transporte

1. A aplicação abre a janela de autorização em `/pc`. O Access deve proteger essa página e `/pc/socket`. Em ambos os pedidos o Worker verifica a assinatura RS256 do JWT com as chaves públicas do emissor e valida emissor, audiência, prazo e conta permitida. Um pedido sem identificação válida falha mesmo que o Origin e o IP pareçam legítimos.
2. A janela tem uma política CSP com nonce, impede a inclusão em frames e não usa cache. Antes de abrir a WebSocket na sua própria origem, exige uma resposta da janela que a abriu, com origem exata. Ambas as páginas validam a origem e a janela de cada mensagem. A sessão do Access fica no contexto de navegação do PC. Redirecionamentos que cortem a ligação com a janela de origem ou políticas que bloqueiem popups impedem a ligação. Validar o fluxo completo na PWA com Access antes da ativação.
3. Um Durable Object coordenador gera um identificador por sessão com `newUniqueId()`. Só o desktop autorizado pode criar uma sala. A chave AES de 256 bits é gerada pelo desktop e fica no fragmento do QR. O identificador da sala e a chave de cifra são distintos.
4. A página do telefone abre `/phone` com subprotocolo `gtr.<id>`. O endereço HTTP não inclui o identificador. O Worker verifica a origem e o formato, aplica limites e verifica a pertença ao namespace por `idFromString()` antes de contactar o coordenador. Este teste de namespace não comprova que a sala está ativa. O coordenador confere o prazo e só aceita o primeiro telefone de uma sala existente. Nunca reutiliza um ID fornecido pelo cliente para criar uma sala.
5. Cada sentido admite uma única mensagem binária, de 29 a 32 768 bytes, por ordem de oferta e resposta. O PC e o telefone cifram o SDP por AES-GCM e autenticam a sala e o sentido. O coordenador nunca recebe a chave. O canal de dados WebRTC transporta as fotografias diretamente. O Worker não tem uma rota de documentos, acesso ao catálogo, credenciais de extração ou ligação ao contador de guias. A aplicação não envia imagens para o Worker. Um servidor que reencaminha mensagens cifradas não consegue certificar o conteúdo enviado por um cliente modificado. A ordem, o tamanho e o número de mensagens limitam essa superfície.
6. Os interlocutores fecham a sinalização quando estabelecem a ligação direta. A sala expira em 120 segundos no máximo, mesmo perante atrasos dos temporizadores. A desconexão, o erro ou a violação do protocolo removem a sala e encerram o par. Um reinício perde todas as sessões em memória. Não há chamadas ao armazenamento do Durable Object. A sessão direta posterior e a sua inatividade são geridas pelos dois dispositivos.

## Limites e privacidade

- O limite configurado é de 30 pedidos por 60 segundos por IP. Uma segunda chave por tipo de ligação admite 30 entradas válidas por 60 segundos por localização Cloudflare. Estes limites distribuídos são aproximados. O coordenador recusa mais de quatro salas simultâneas e mais de 12 aberturas por minuto enquanto a instância estiver ativa. Estes limites são independentes das quotas de análise.
- A rota pública do telefone continua a consumir pedidos do Worker mesmo em recusas. Um atacante pode provocar indisponibilidade, sobretudo se houver partilha de limites da conta. Antes da exposição, avaliar a capacidade, alertas, uma regra de limite à entrada e um procedimento para desativar apenas este serviço. O bloqueio por IP pode também afetar utilizadores legítimos atrás do mesmo router.
- Tratar o QR e o subprotocolo como dados temporários confidenciais. Um terceiro que veja o QR pode chegar primeiro. Nesse caso terminar a sessão e gerar outro QR. Não registar cabeçalhos, frames, JWT, IDs ou imagens. A configuração desliga a observabilidade do Worker. Os metadados operacionais ou de autenticação do fornecedor obedecem às políticas da conta. Rever retenção e limitar o acesso aos registos.
- O controlo de origem abrange o domínio inteiro. Outros caminhos no mesmo domínio partilham a origem. Para a pré-visualização escolher uma origem HTTPS exclusiva, sem scripts de terceiros, sem catálogo e com dados sintéticos. Não alterar as políticas nem o alojamento de produção para o ensaio.

## Validação local em Windows

A partir da raiz da cópia isolada, com as dependências já fixadas em `worker/package-lock.json` disponíveis em `worker/node_modules`, executar em PowerShell os comandos seguintes.

```powershell
node --test remote/signal/worker.test.mjs
node remote/signal/build.mjs --local
.\worker\node_modules\.bin\workerd.cmd test remote/signal/local.capnp
```

O teste Workerd usa um par RSA sintético criado em memória, uma cópia local da resposta de certificados, um limite de entrada simulado e um coordenador real em memória. Todo o tráfego de saída é redirecionado para a fixture local. O teste comprova recusa anónima, audiência e conta, origem, rejeição de um ID alheio, WebSockets nos dois lados, encaminhamento, segundo telefone, encerramento normal dos dois lados com código 1000 e recusa após fecho. A mensagem informativa de desconexão de um peer pode surgir no fim de um teste aprovado.

Para servir exclusivamente à automação local, após a compilação com `--local`, executar o comando seguinte e terminar com Ctrl+C depois do teste.

```powershell
.\worker\node_modules\.bin\workerd.cmd serve remote/signal/local.capnp
```

O teste espera o cliente em `http://127.0.0.1:8080`, o popup em `http://127.0.0.1:8787/pc` e a WebSocket do telefone em `ws://127.0.0.1:8787/phone`. Usar apenas páginas locais do ensaio com essas origens. O servidor só escuta em loopback e simula um utilizador autenticado. Não expor a porta, não criar um túnel e nunca publicar `local.capnp`, `fixture.mjs`, `certs.mjs` nem a respetiva compilação. Esta configuração não se destina a um telefone físico.

## Preparação de uma futura pré-visualização autorizada

- Reservar um Worker, namespace SQLite e configuração de Access exclusivos do ensaio. Confirmar a disponibilidade dos nomes e um identificador de rate limit independente. Restringir `/pc` e `/pc/*` na mesma aplicação Access às duas contas previstas. Deixar apenas a ligação do telefone em `/phone` sem autenticação interativa. Não desativar a proteção de outro serviço.
- Definir `SIGNAL_ORIGIN` e `APP_ORIGIN` com origens HTTPS exatas, sem caminhos ou barra final. Fazer coincidir os endereços autorizados do cliente e a CSP do telefone. A configuração privada deste Worker requer `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` e `ALLOWED_EMAILS`. Usar a audiência dedicada e a lista privada de uma ou duas contas separadas por vírgula. Nunca importar credenciais ou parâmetros privados da extração.
- Compilar em cópia limpa com `node remote/signal/build.mjs`. O único módulo a publicar para o serviço é `remote/signal/.generated/worker.mjs`. A compilação exclui a interface da extração. O pacote do site deve excluir este diretório inteiro. Confirmar que não existem ficheiros privados ou de teste entre os recursos a publicar.
- Validar primeiro as recusas sem sessão em ambas as rotas do PC e sem convite válido na rota pública. Depois testar com a conta autorizada e dispositivos físicos. Interromper se o Access bloquear a ligação do telefone, não conservar a relação entre janelas ou aceitar uma criação anónima. Não substituir o Access por uma simples verificação de Origin.
- Para remover a pré-visualização, desativar a página de ensaio e o respetivo Worker, confirmar o encerramento das sessões e remover unicamente as associações, a aplicação Access e o namespace de teste autorizados. Preservar todos os recursos e dados de produção.

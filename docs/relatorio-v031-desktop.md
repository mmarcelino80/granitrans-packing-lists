# Granitrans Packing List v0.3.1 Desktop

## Âmbito da revisão

A [PR #4](https://github.com/mmarcelino80/granitrans-packing-lists/pull/4) conserva os quatro commits anteriores até `31f5d99172d105acaff9404081a5feba6fa6f2cb`. A v0.3 publicada tem como base `3703ab47c9b0064c854c05dd4e612c952ebbd0c2`. A atualização da aplicação e do Worker aguarda aprovação.

### Conferência humana

1. Anexe as guias por ordem. O desktop aceita até três pedidos em simultâneo. O progresso e o tempo total ficam visíveis na aplicação. A medição local `granitrans-analysis` regista a duração total, a autenticação e os tempos de cada pedido, sem conteúdo ou identificação dos ficheiros.
2. Confira a descarga física e a linha de cada origem. O Worker pede o campo oficial `guideNumber` como texto ou valor nulo só no desktop. Uma leitura em falta, ilegível ou contraditória exige correção. Em **Conferir números das guias**, compare o número junto de cada ficheiro e corrija-o nesse campo. Mantêm-se zeros, séries e separadores. Os números iguais na mesma origem aparecem uma única vez.
3. Na ausência de uma data inequívoca, confira a documentação e preencha **Data de carregamento** ou edite a data no texto de cada descarga em DD/MM/AAAA. A data aprovada determina o nome do ficheiro. Corrija também os elementos em dúvida e confirme os avisos antes de aprovar. Editar retira a aprovação.
4. Cada descarga física produz um PDF. A única exceção é o conjunto Negrais e Logística, com textos e aprovações independentes, a mesma data e uma página nova para o início de Logística. A divergência numa secção não impede o PDF de outra descarga identificada. Se ainda faltar determinar a descarga de uma guia, conclua a análise ou retire essa guia antes de exportar.
5. O mobile mantém as leituras sequenciais, a rota francesa, o TXT e o email. Não há migrações de dados, alterações de credenciais ou mudanças de quotas.

### Casos de exportação validados

| Descargas físicas | Ficheiros |
| --- | --- |
| Negrais | 1 individual |
| Logística | 1 individual |
| Negrais e Logística | 1 conjunto |
| Negrais e Braga | 2 individuais |
| Logística e Braga | 2 individuais |
| Negrais, Logística e Braga | 1 conjunto e 1 individual |
| Negrais, Logística, Santiago e Paris | 1 conjunto e 2 individuais |
| Paris, Thionville e Valence | 3 individuais |
| Braga, Penafiel e Coimbra | 3 individuais |

### Testes com dados sintéticos

| Validação | Resultado |
| --- | --- |
| `node --test` com Poppler | 131 aprovados, sem omissões |
| `python -B -m unittest discover -s tests -v` | 66 aprovados, incluindo Chromium, Firefox, Poppler e MuPDF |
| Microsoft Edge 159 em perfil isolado | 19 testes de navegador repetidos no Edge, todos aprovados |
| `npm --offline --prefix worker run build` | Compilação concluída |
| `npm --offline --prefix worker run test:runtime` | Workerd aprovado. Em três tentativas concorrentes, duas distintas foram aceites e a repetição devolveu 409 |
| Seis exportações pelo desktop | Nove páginas A4, 72 quadrados de 8 pt. Mesma linha de base, origem em negrito a #96020B e números em preto regular de 10,7 pt |

O ensaio em `tests/test_parallel_desktop.py` liga a página à janela de autenticação e ao código do Worker com autenticação sintética, armazenamento de quota em memória e fornecedor local simulado. No Edge, cinco guias distintas e uma cópia produziram cinco pedidos com pico de três em simultâneo. Terminaram pela ordem 2, 4, 3, 5, 1. Após uma falha 502 deliberada na segunda guia, a repetição enviou apenas essa guia. A ordem original, os números e os armazéns foram conferidos após a recuperação.

O lote sintético demorou 1,307 s no Edge, incluindo 407 ms de autenticação simulada. Os tempos por pedido foram 833, 237, 505, 192 e 235 ms. A repetição levou 382 ms, incluindo 149 ms do pedido. Os atrasos são artificiais. Não é possível extrapolar estes tempos para os 52 s observados em produção. A qualidade da leitura de documentos reais e a latência do fornecedor continuam por medir. O modelo mantém-se em `gpt-6-luna`, com raciocínio `medium` e `store: false`. O navegador controla a minimização e o foco da janela de autenticação.

## Procedimento futuro de publicação e reversão

**Executar apenas com autorização expressa para a revisão exata da PR #4.** Os procedimentos de publicação antigos estão vinculados a revisões anteriores. Não utilizar os identificadores anteriores como destino da v0.3.1.

1. Reconfirmar o SHA aprovado, a árvore correspondente, a base de main, a elegibilidade da PR e o estado atual do Pages. Registar o UUID que efetivamente recebe 100% do tráfego do Worker Granitrans e o respetivo recibo. Parar se main, a PR, o tráfego ou as configurações tiverem mudado.
2. A partir de uma cópia limpa do SHA aprovado, compilar o Worker com o lockfile, registar o SHA-256 e validar o TOML privado. Conferir os três segredos por nome e tipo, a configuração de Access, as origens, o contador existente e os limites de 25 guias por utilizador e 50 globais por dia UTC. Nunca imprimir valores privados. Usar o curl do Windows, sem seguir redirecionamentos, para verificar que GET anónimo em `/auth`, `/session-check` e `/extract` devolve 302 para o domínio e o caminho de login corretos.
3. Carregar uma única candidata com Wrangler, mantendo as variáveis e a extração ativa, sem alterar secrets, migrações, regras ou URLs de pré-visualização. Confirmar etiqueta, bindings e namespace de quotas. Registar o UUID da candidata. Reconfirmar o tráfego antes de o passar a 100% para a nova versão. Se faltar uma resposta, consultar primeiro o estado sem repetir o comando.
4. Repetir a verificação de Access e confirmar a sessão autorizada em `/auth` sem enviar uma guia. Só então tornar a PR pronta e integrar com o SHA aprovado como condição. Guardar o commit real da integração e comparar a árvore e os pais. Aguardar o sucesso de GitHub Pages e comparar os recursos públicos com a revisão, incluindo módulos, manifestos e ícones. Confirmar o Worker ativo e a versão no cabeçalho.
5. Antes da integração, se a validação falhar, manter o frontend v0.3 e repor o UUID anterior apenas se a candidata registada continuar a 100%. Após a integração, reverter primeiro o commit de integração por PR própria, usando o primeiro pai como referência. Confirmar o Pages v0.3 e só depois repor o Worker anterior. Não reescrever o histórico. Se existirem alterações concorrentes, reconciliar os estados antes de intervir. Confirmar tráfego, bindings e Access no fim.

Nenhuma destas operações de produção fez parte da validação. Os testes não enviaram documentos para serviços externos nem consumiram créditos da OpenAI.

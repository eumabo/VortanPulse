# Vortan Pulse — correções desta revisão

## Corrigido no código

- Corrigida a escala decimal do custo em reais (`costBrl`) antes de registrar o custo no Supabase.
- O cálculo de IA usa o modelo `gpt-6-luna` e a tarifa conservadora de cache write de 12 horas quando a API não informa esse detalhe.
- A reserva considera o tamanho máximo da entrada com margem para o overhead da API e o limite de saída configurado.
- A cotação USD/BRL agora exige `AI_USD_BRL_UPDATED_AT`; se estiver ausente, inválida, no futuro além da tolerância ou tiver mais de 7 dias, a IA fica desativada.
- A migration de créditos atribui o plano Básico a workspaces novos e corrige workspaces existentes sem conta/plano, preservando planos válidos e demais configurações.
- Se o custo final ultrapassar a reserva, o sistema tenta cobrar do saldo restante. Se nem o saldo inteiro cobrir o custo, cobra o saldo disponível, registra auditoria e suspende novas chamadas de IA para aquela empresa.
- Atualizados testes e documentação correspondentes.

## Configuração necessária antes de ativar IA

Definir nos secrets das Edge Functions:

- `OPENAI_API_KEY`
- `AI_USD_BRL` — cotação revisada
- `AI_USD_BRL_UPDATED_AT` — timestamp ISO da revisão, por exemplo `2026-12-13T12:00:00Z`

Atualizar o timestamp sempre que a cotação for revisada. Com mais de 7 dias, a IA é desativada automaticamente.

## Ainda depende de configuração externa

- O projeto não identifica um gateway de pagamento integrado para recargas. O botão atual registra um pedido pendente; não existe checkout real nem liberação automática por um provedor até configurar o adaptador e a validação de webhook correspondente.
- Recarga automática no cartão continua fora desta etapa.
- A migration precisa ser aplicada primeiro em homologação e testada antes de produção.

## Verificação executada nesta revisão

- `node --check` em todos os arquivos JavaScript: aprovado.
- Verificações manuais executáveis do cálculo, conversão BRL, arredondamento, reserva e validade da cotação: aprovadas.
- Verificação estática simples de blocos SQL/dollar quotes: aprovada.
- `npm ci` excedeu o tempo disponível; portanto Vitest e build não puderam ser executados neste ambiente.
- Nenhuma migration foi aplicada ao Supabase e nenhum dado remoto foi alterado.

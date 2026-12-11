import pandas as _pd

# Com o pyarrow instalado (o retrato da equipe usa Parquet), o pandas 3 passaria a guardar todo texto em pyarrow:
# muda a memória e o compartilhamento de textos (contrato.compartilhar_textos). O texto continua como sempre foi.
_pd.set_option("mode.string_storage", "python")

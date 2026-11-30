# Convert one PostgreSQL connection URI from stdin into a PGPASSFILE record.
# Only the exact production target and scrolith_migrator login are accepted.
# The connection URI and decoded password are never written to stderr.

function fail() {
  failed = 1
  print "Rejected migrator connection URI; no database connection was attempted." > "/dev/stderr"
  exit 78
}

function hex_value(char, position) {
  char = toupper(char)
  position = index("0123456789ABCDEF", char)
  return position ? position - 1 : -1
}

function decode_password(encoded,    i, pair, high, low, value, result, char) {
  result = ""
  for (i = 1; i <= length(encoded); i++) {
    char = substr(encoded, i, 1)
    if (char == "%") {
      pair = substr(encoded, i + 1, 2)
      if (length(pair) != 2) fail()
      high = hex_value(substr(pair, 1, 1))
      low = hex_value(substr(pair, 2, 1))
      if (high < 0 || low < 0) fail()
      value = high * 16 + low
      if (value == 0 || value == 10 || value == 13 || value < 32 || value == 127) fail()
      result = result sprintf("%c", value)
      i += 2
    } else {
      if (char == ":" || char == "/" || char == "@" || char == "?" || char == "#" || char == "\\") fail()
      result = result char
    }
  }
  if (length(result) == 0) fail()
  return result
}

function pgpass_escape(value,    i, char, result) {
  result = ""
  for (i = 1; i <= length(value); i++) {
    char = substr(value, i, 1)
    if (char == "\\" || char == ":") result = result "\\"
    result = result char
  }
  return result
}

{
  if (NR != 1 || length($0) == 0 || index($0, "#")) fail()
  uri = $0
  if (substr(uri, 1, 13) == "postgresql://") uri = substr(uri, 14)
  else if (substr(uri, 1, 11) == "postgres://") uri = substr(uri, 12)
  else fail()

  at = 0
  for (i = 1; i <= length(uri); i++) if (substr(uri, i, 1) == "@") at = i
  if (!at) fail()
  user_info = substr(uri, 1, at - 1)
  host_and_path = substr(uri, at + 1)
  separator = index(user_info, ":")
  if (!separator || substr(user_info, 1, separator - 1) != "scrolith_migrator") fail()
  password = decode_password(substr(user_info, separator + 1))

  query = index(host_and_path, "?")
  if (query) host_and_path = substr(host_and_path, 1, query - 1)
  slash = index(host_and_path, "/")
  if (!slash) fail()
  authority = substr(host_and_path, 1, slash - 1)
  database = substr(host_and_path, slash + 1)
  if (database != "scrolith") fail()

  colon = index(authority, ":")
  if (colon) {
    host = substr(authority, 1, colon - 1)
    port = substr(authority, colon + 1)
  } else {
    host = authority
    port = "5432"
  }
  if (host != "psql-scrolith-prod-sea-2026.postgres.database.azure.com" || port != "5432") fail()

  printf "%s:5432:scrolith:scrolith_migrator:%s\n", host, pgpass_escape(password)
  emitted = 1
}

END {
  if (!emitted && !failed) fail()
}

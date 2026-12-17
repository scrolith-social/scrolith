# New-account monitoring

This proposal creates a Log Analytics workspace with public ingestion and queries disabled, a private-only Azure Monitor Private Link scope, its workspace association, and a private endpoint. It does not configure the private DNS zones, link them to networks, create roles, deploy applications or verify log ingestion.

Azure Monitor Private Link uses multiple shared DNS zones. Review their complete list, existing links, regional endpoints and effects on all connected workloads before implementing DNS. Verify private ingestion and query paths with synthetic records and independently check Container Apps console and system diagnostic routing before relying on monitoring. Refer to [Microsoft's private link guidance](https://learn.microsoft.com/en-us/azure/azure-monitor/logs/private-link-configure).

An operator must select workspace retention and a daily ingestion quota. The quota can stop collection of operational or security logs and needs monitoring and an escalation procedure. It is not a hard cap on all Azure charges. Validate regional availability, costs, retention obligations, private DNS, RBAC and a fresh what-if in the new account. The existing release and deployment workflows remain blocked. No Azure execution is authorized by this source.

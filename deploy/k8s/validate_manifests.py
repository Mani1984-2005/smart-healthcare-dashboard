#!/usr/bin/env python3
"""
MediCare Pro — offline Kubernetes manifest validator (C11 Stage 3).

Runs with no cluster, no kubectl and no network: it parses the five manifests
in deploy/k8s/ with PyYAML and cross-checks them against each other, against
the Dockerfiles (image UID/GID, non-root USER) and against the backend's
storage contract (PRIVATE_STORAGE_DIR must exist, be absolute and live outside
UPLOAD_DIR).

Usage:
    python deploy/k8s/validate_manifests.py

Exit code 0 = every check passed, 1 = at least one FAIL.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parents[2]
K8S = REPO / "deploy" / "k8s"
MANIFESTS = [
    "00-namespace-config.yaml",
    "10-postgres.yaml",
    "20-backend.yaml",
    "30-frontend.yaml",
    "40-migrate-job.yaml",
]

results: list[tuple[str, str, str]] = []


def check(category: str, name: str, ok: bool, detail: str = "") -> None:
    results.append((category, name, "PASS" if ok else "FAIL", detail))


def load_docs() -> list[tuple[str, dict]]:
    docs: list[tuple[str, dict]] = []
    for fname in MANIFESTS:
        text = (K8S / fname).read_text(encoding="utf-8")
        for doc in yaml.safe_load_all(text):
            if doc is None:
                continue
            docs.append((fname, doc))
    return docs


def pod_spec(workload: dict) -> dict | None:
    return (workload.get("spec") or {}).get("template", {}).get("spec")


# ---------------------------------------------------------------------------
# 1. Parsing / inventory
# ---------------------------------------------------------------------------
docs = load_docs()
by_kind: dict[str, list[dict]] = {}
for fname, doc in docs:
    by_kind.setdefault(doc.get("kind", "?"), []).append(doc)

check("parse", "all five manifests parse with yaml.safe_load_all", True,
      f"{len(docs)} objects: " + ", ".join(f"{k}x{len(v)}" for k, v in sorted(by_kind.items())))

EXPECTED_KINDS = {
    "Namespace": 1, "ConfigMap": 1, "StatefulSet": 1, "Service": 3,
    "Deployment": 2, "PersistentVolumeClaim": 2, "HorizontalPodAutoscaler": 1,
    "Ingress": 1, "Job": 1, "NetworkPolicy": 1,
}
for kind, count in EXPECTED_KINDS.items():
    actual = len(by_kind.get(kind, []))
    check("inventory", f"{kind} count == {count}", actual == count, f"found {actual}")

# ---------------------------------------------------------------------------
# 2. Secrets: nothing committable may be present
# ---------------------------------------------------------------------------
for fname, doc in by_kind.get("Secret", []):
    check("secrets", "no Secret object with data/stringData is committed", False,
          f"{fname}: {doc.get('metadata', {}).get('name')}")
if not by_kind.get("Secret"):
    check("secrets", "no Secret object with data/stringData is committed", True,
          "secrets are created out-of-band (00-namespace-config.yaml comments)")

for fname, doc in docs:
    raw = yaml.dump(doc)
    for token in ("REPLACE_ME", "changeme", "password123"):
        if token.lower() in raw.lower():
            check("secrets", "no placeholder credential token in manifests", False,
                  f"{fname}: {token}")

# ---------------------------------------------------------------------------
# 3. Namespace hygiene
# ---------------------------------------------------------------------------
for fname, doc in docs:
    if doc.get("kind") == "Namespace":
        continue
    ns = (doc.get("metadata") or {}).get("namespace")
    check("namespace", f"{doc['kind']}/{doc['metadata']['name']} in medicare-pro",
          ns == "medicare-pro", f"namespace={ns}")

# ---------------------------------------------------------------------------
# 4. Workload security context + resources + probes
# ---------------------------------------------------------------------------
# Explicit, documented deviations (each one is justified in
# MODULE_1_C11_DEPLOYMENT_READINESS_REPORT.md and must stay visible here).
EXCEPTED_PROBES = {
    ("StatefulSet", "postgres", "livenessProbe"):
        "readiness-only by design; restarting a database on probe failure "
        "risks crash loops during load/failover",
}

# Third-party images that are pulled, not built by this repository.
THIRD_PARTY_IMAGES = {"postgres:16-alpine"}

for kind in ("Deployment", "StatefulSet", "Job"):
    for doc in by_kind.get(kind, []):
        name = doc["metadata"]["name"]
        spec = pod_spec(doc)
        psc = spec.get("securityContext") or {}
        prefix = f"{kind}/{name}"

        check("pod-security", f"{prefix} runAsNonRoot", psc.get("runAsNonRoot") is True)
        check("pod-security", f"{prefix} seccompProfile RuntimeDefault",
              (psc.get("seccompProfile") or {}).get("type") == "RuntimeDefault")
        check("pod-security", f"{prefix} automountServiceAccountToken false",
              spec.get("automountServiceAccountToken") is False)
        check("pod-security", f"{prefix} runAsUser/runAsGroup set",
              bool(psc.get("runAsUser")) and bool(psc.get("runAsGroup")),
              f"uid={psc.get('runAsUser')} gid={psc.get('runAsGroup')}")

        for container in spec.get("containers", []):
            cname = container["name"]
            csc = container.get("securityContext") or {}
            check("container-security", f"{prefix}/{cname} allowPrivilegeEscalation false",
                  csc.get("allowPrivilegeEscalation") is False)
            check("container-security", f"{prefix}/{cname} readOnlyRootFilesystem true",
                  csc.get("readOnlyRootFilesystem") is True)
            check("container-security", f"{prefix}/{cname} capabilities drop ALL",
                  "ALL" in ((csc.get("capabilities") or {}).get("drop") or []))

            res = container.get("resources") or {}
            for side in ("requests", "limits"):
                r = res.get(side) or {}
                check("resources", f"{prefix}/{cname} resources.{side} cpu+memory",
                      bool(r.get("cpu")) and bool(r.get("memory")), str(r))

            if kind in ("Deployment", "StatefulSet"):
                probes = {p: container.get(p) for p in ("readinessProbe", "livenessProbe")}
                for pname, probe in probes.items():
                    key = (kind, name, pname)
                    if not probe and key in EXCEPTED_PROBES:
                        check("probes", f"{prefix}/{cname} {pname}", True,
                              "documented exception: " + EXCEPTED_PROBES[key])
                        continue
                    ok = bool(probe)
                    detail = ""
                    if ok:
                        target = probe.get("httpGet") or probe.get("exec") or {}
                        detail = str(target.get("path") or target.get("command"))
                        ok = bool(detail)
                    check("probes", f"{prefix}/{cname} {pname}", ok, detail)

            # volumeMounts must reference declared volumes
            declared = {v["name"] for v in (spec.get("volumes") or [])}
            vct = {vt["metadata"]["name"]
                   for vt in ((doc.get("spec") or {}).get("volumeClaimTemplates") or [])}
            for vm in container.get("volumeMounts", []):
                check("volumes", f"{prefix}/{cname} mount '{vm['name']}' declared",
                      vm["name"] in declared or vm["name"] in vct,
                      f"-> {vm.get('mountPath')}")

# ---------------------------------------------------------------------------
# 5. PVC / volumeClaimTemplate integrity + storage path contract
# ---------------------------------------------------------------------------
pvc_names = {d["metadata"]["name"] for d in by_kind.get("PersistentVolumeClaim", [])}
for doc in by_kind.get("Deployment", []) + by_kind.get("StatefulSet", []):
    spec = pod_spec(doc)
    for vol in spec.get("volumes", []):
        claim = (vol.get("persistentVolumeClaim") or {}).get("claimName")
        if claim:
            check("pvc", f"{doc['metadata']['name']} claim '{claim}' exists in repo",
                  claim in pvc_names, f"known: {sorted(pvc_names)}")
    for vt in (doc.get("spec") or {}).get("volumeClaimTemplates") or []:
        check("pvc", f"{doc['metadata']['name']} volumeClaimTemplate "
                     f"'{vt['metadata']['name']}' has storage request",
              bool(((vt["spec"].get("resources") or {}).get("requests") or {}).get("storage")))

for pvc in by_kind.get("PersistentVolumeClaim", []):
    name = pvc["metadata"]["name"]
    spec = pvc["spec"]
    check("pvc", f"{name} accessModes ReadWrite* and size set",
          bool(spec.get("accessModes")) and
          bool(((spec.get("resources") or {}).get("requests") or {}).get("storage")),
          f"{spec.get('accessModes')} "
          f"{((spec.get('resources') or {}).get('requests') or {}).get('storage')}")
    check("pvc", f"{name} no storageClass pinning (dynamic provisioning)",
          "storageClassName" not in spec)

# Storage contract: backend mounts exactly the paths the application requires.
config = by_kind["ConfigMap"][0]["data"]
upload_dir = config.get("UPLOAD_DIR", "")
private_dir = config.get("PRIVATE_STORAGE_DIR", "")
check("storage", "UPLOAD_DIR is absolute", upload_dir.startswith("/"), upload_dir)
check("storage", "PRIVATE_STORAGE_DIR is absolute", private_dir.startswith("/"), private_dir)
check("storage", "PRIVATE_STORAGE_DIR outside UPLOAD_DIR",
      private_dir != upload_dir and not private_dir.startswith(upload_dir.rstrip("/") + "/"),
      f"{private_dir} vs {upload_dir}")

backend = next(d for d in by_kind["Deployment"] if d["metadata"]["name"] == "backend")
mounts = {vm["mountPath"] for c in pod_spec(backend)["containers"]
          for vm in c.get("volumeMounts", [])}
check("storage", "backend mounts UPLOAD_DIR", upload_dir in mounts, str(sorted(mounts)))
check("storage", "backend mounts PRIVATE_STORAGE_DIR", private_dir in mounts,
      str(sorted(mounts)))
check("storage", "backend mounts /tmp (Ghostscript/os.tmpdir)", "/tmp" in mounts)

# ---------------------------------------------------------------------------
# 6. Image UID/GID vs Dockerfiles (non-root verification)
# ---------------------------------------------------------------------------
backend_df = (REPO / "backend" / "Dockerfile").read_text(encoding="utf-8")
frontend_df = (REPO / "frontend" / "Dockerfile").read_text(encoding="utf-8")

m = re.search(r"--uid\s+(\d+)", backend_df)
image_uid = int(m.group(1)) if m else None
m = re.search(r"--gid\s+(\d+)", backend_df)
image_gid = int(m.group(1)) if m else None
check("dockerfile", "backend Dockerfile creates non-root UID/GID",
      image_uid is not None and image_gid is not None, f"uid={image_uid} gid={image_gid}")
check("dockerfile", "backend Dockerfile USER is non-root",
      bool(re.search(r"^USER\s+(?!(root|0)\b)\S+", backend_df, re.M)),
      re.search(r"^USER\s+\S+", backend_df, re.M).group(0))
check("dockerfile", "frontend Dockerfile never switches back to root",
      not re.search(r"^USER\s+(root|0)\s*$", frontend_df, re.M) and
      "nginx-unprivileged" in frontend_df)

b_psc = pod_spec(backend)["securityContext"]
check("uid-match", "backend manifest UID/GID == image medcare UID/GID",
      b_psc.get("runAsUser") == image_uid and b_psc.get("runAsGroup") == image_gid,
      f"manifest {b_psc.get('runAsUser')}:{b_psc.get('runAsGroup')} vs "
      f"image {image_uid}:{image_gid}")
check("uid-match", "backend fsGroup == image GID",
      b_psc.get("fsGroup") == image_gid, f"fsGroup={b_psc.get('fsGroup')}")

frontend = next(d for d in by_kind["Deployment"] if d["metadata"]["name"] == "frontend")
f_psc = pod_spec(frontend)["securityContext"]
check("uid-match", "frontend manifest UID/GID == nginx-unprivileged default 101",
      f_psc.get("runAsUser") == 101 and f_psc.get("runAsGroup") == 101,
      f"{f_psc.get('runAsUser')}:{f_psc.get('runAsGroup')}")
check("uid-match", "frontend fsGroup set (emptyDir /var/cache/nginx writable)",
      f_psc.get("fsGroup") == 101, f"fsGroup={f_psc.get('fsGroup')}")

postgres = by_kind["StatefulSet"][0]
pg_psc = pod_spec(postgres)["securityContext"]
check("uid-match", "postgres manifest UID/GID/fsGroup == 70 (alpine postgres)",
      pg_psc.get("runAsUser") == 70 and pg_psc.get("runAsGroup") == 70 and
      pg_psc.get("fsGroup") == 70,
      f"{pg_psc.get('runAsUser')}:{pg_psc.get('runAsGroup')} fsGroup={pg_psc.get('fsGroup')}")
pg_mounts = {vm["mountPath"] for c in pod_spec(postgres)["containers"]
             for vm in c.get("volumeMounts", [])}
check("storage", "postgres data dir on PVC + /tmp + /var/run/postgresql writable",
      {"/var/lib/postgresql/data", "/tmp", "/var/run/postgresql"} <= pg_mounts,
      str(sorted(pg_mounts)))

# PGDATA must live in a SUBDIRECTORY of the PVC mount (C11 Stage 3, verified
# against postgres-16 + kubelet sources): fsGroup only ever does
# Lchown(path, -1, gid) + mode |= 0770|setgid, so the claim root stays owned
# by root — initdb as uid 70 can neither chmod it (EPERM) nor get past
# ext4's lost+found ("directory exists but is not empty"), and a root-level
# 0700 data dir gets group-write re-applied on every restart, which
# checkDataDir() rejects (st_mode & (S_IWGRP|S_IRWXO)).
pg_env = {e["name"]: e.get("value") for c in pod_spec(postgres)["containers"]
          for e in c.get("env", []) if "value" in e}
pgdata = pg_env.get("PGDATA", "")
check("storage", "postgres PGDATA env is set", bool(pgdata), pgdata)
check("storage", "postgres PGDATA is a subdir of the PVC mount (not the root)",
      pgdata.startswith("/var/lib/postgresql/data/") and pgdata != "/var/lib/postgresql/data",
      pgdata)
check("storage", "postgres PGDATA nested under an actual volumeMount",
      any(pgdata.startswith(m.rstrip("/") + "/") for m in pg_mounts),
      f"{pgdata} vs {sorted(pg_mounts)}")

# Every pod that combines fsGroup with a persistent claim needs an explicit
# fsGroupChangePolicy: with the default (Always) the kubelet re-chmods the
# data dir group-writable on each start and postgres FATALs on boot.
for kind in ("Deployment", "StatefulSet"):
    for doc in by_kind.get(kind, []):
        spec = pod_spec(doc)
        psc = spec.get("securityContext") or {}
        has_claim = any(v.get("persistentVolumeClaim") for v in spec.get("volumes", [])) or \
            bool((doc.get("spec") or {}).get("volumeClaimTemplates"))
        if psc.get("fsGroup") and has_claim:
            check("storage", f"{kind}/{doc['metadata']['name']} fsGroupChangePolicy OnRootMismatch",
                  psc.get("fsGroupChangePolicy") == "OnRootMismatch",
                  str(psc.get("fsGroupChangePolicy")))

migrate = next(d for d in by_kind["Job"] if d["metadata"]["name"] == "db-migrate")
m_psc = pod_spec(migrate)["securityContext"]
check("uid-match", "db-migrate UID/GID == image medcare UID/GID",
      m_psc.get("runAsUser") == image_uid and m_psc.get("runAsGroup") == image_gid,
      f"{m_psc.get('runAsUser')}:{m_psc.get('runAsGroup')}")
check("volumes", "db-migrate has no volume mounts (DB-only writes)",
      not any(c.get("volumeMounts") for c in pod_spec(migrate)["containers"]))

# ---------------------------------------------------------------------------
# 7. ConfigMap / Secret references
# ---------------------------------------------------------------------------
cm_names = {d["metadata"]["name"] for d in by_kind.get("ConfigMap", [])}
secret_text = (K8S / "00-namespace-config.yaml").read_text(encoding="utf-8")
referenced_secrets: set[tuple[str, str]] = set()

for fname, doc in docs:
    spec = pod_spec(doc) if doc.get("kind") in ("Deployment", "StatefulSet", "Job") else None
    if not spec:
        continue
    for ref in spec.get("envFrom", []):
        if "configMapRef" in ref:
            n = ref["configMapRef"]["name"]
            check("refs", f"{doc['metadata']['name']} envFrom ConfigMap '{n}' exists",
                  n in cm_names, f"known {sorted(cm_names)}")
        if "secretRef" in ref:
            n = ref["secretRef"]["name"]
            check("refs", f"{doc['metadata']['name']} envFrom Secret '{n}' documented",
                  f"secret generic {n}" in secret_text or n in secret_text, n)
    for c in spec.get("containers", []):
        for env in c.get("env", []):
            vf = env.get("valueFrom") or {}
            if "secretKeyRef" in vf:
                referenced_secrets.add((vf["secretKeyRef"]["name"],
                                       vf["secretKeyRef"]["key"]))
            if "configMapKeyRef" in vf:
                n, k = vf["configMapKeyRef"]["name"], vf["configMapKeyRef"]["key"]
                ok = n in cm_names and k in (by_kind["ConfigMap"][0]["data"] or {})
                check("refs", f"configMapKeyRef {n}.{k} exists", ok)

for sname, key in sorted(referenced_secrets):
    check("refs", f"secretKeyRef {sname}.{key} documented out-of-band",
          key in secret_text and f"secret generic {sname}" in secret_text)

# ---------------------------------------------------------------------------
# 8. NetworkPolicy, Service, Ingress, HPA wiring
# ---------------------------------------------------------------------------
workload_labels: dict[str, dict] = {}
for kind in ("Deployment", "StatefulSet", "Job"):
    for doc in by_kind.get(kind, []):
        workload_labels[doc["metadata"]["name"]] = \
            (doc.get("spec", {}).get("template", {}).get("metadata", {}) or {}).get("labels", {})

service_names = {d["metadata"]["name"] for d in by_kind.get("Service", [])}
for svc in by_kind.get("Service", []):
    sel = svc["spec"].get("selector") or {}
    matches = any(all(lbls.get(k) == v for k, v in sel.items())
                  for lbls in workload_labels.values())
    check("service", f"Service/{svc['metadata']['name']} selector matches a workload",
          matches, str(sel))

for np in by_kind.get("NetworkPolicy", []):
    sel = np["spec"]["podSelector"].get("matchLabels", {})
    matches = any(all(lbls.get(k) == v for k, v in sel.items())
                  for lbls in workload_labels.values())
    check("netpol", f"NetworkPolicy/{np['metadata']['name']} selects a real workload",
          matches, str(sel))
    peers = {tuple(sorted(p["podSelector"]["matchLabels"].items()))
             for rule in np["spec"].get("ingress", []) for p in rule.get("from", [])
             if "podSelector" in p}
    for peer in peers:
        ok = any(all(lbls.get(k) == v for k, v in dict(peer).items())
                 for lbls in workload_labels.values())
        check("netpol", f"  peer {dict(peer)} matches a workload", ok)
    check("netpol", "policyTypes includes Ingress",
          "Ingress" in np["spec"].get("policyTypes", []))

for ing in by_kind.get("Ingress", []):
    for rule in ing["spec"].get("rules", []):
        for path in (rule.get("http") or {}).get("paths", []):
            svc = path["backend"]["service"]["name"]
            check("ingress", f"Ingress path {path['path']} -> Service/{svc}",
                  svc in service_names, f"known {sorted(service_names)}")
    check("ingress", "TLS block present", bool(ing["spec"].get("tls")))
    check("ingress", "no public /uploads path exposed",
          not any(p["path"].startswith("/uploads")
                  for r in ing["spec"].get("rules", [])
                  for p in (r.get("http") or {}).get("paths", [])))

for hpa in by_kind.get("HorizontalPodAutoscaler", []):
    ref = hpa["spec"]["scaleTargetRef"]
    names = [d["metadata"]["name"] for d in by_kind.get(ref["kind"], [])]
    check("hpa", f"HPA targets existing {ref['kind']}/{ref['name']}", ref["name"] in names)
    check("hpa", "minReplicas <= maxReplicas",
          hpa["spec"]["minReplicas"] <= hpa["spec"]["maxReplicas"])

# ---------------------------------------------------------------------------
# 9. Image placeholders (no real registry baked into git)
# ---------------------------------------------------------------------------
for kind in ("Deployment", "StatefulSet", "Job"):
    for doc in by_kind.get(kind, []):
        for c in pod_spec(doc)["containers"]:
            img = c["image"]
            if img in THIRD_PARTY_IMAGES:
                # Pulled upstream image: tag-pinned only (NOT digest-pinned) —
                # recorded as a reproducibility finding in the report, not a
                # hard failure, because digests cannot be resolved offline.
                pinned = "digest-pinned" if "@sha256:" in img else "tag only - digest pinning outstanding"
                check("image", f"{doc['metadata']['name']}/{c['name']} "
                               "third-party image reference", True, f"{img} ({pinned})")
                continue
            check("image", f"{doc['metadata']['name']}/{c['name']} uses REGISTRY/__TAG__ template",
                  img.startswith("REGISTRY/") and img.endswith("__TAG__"), img)

# ---------------------------------------------------------------------------
# 10. Probe endpoints actually exist in the served application
# ---------------------------------------------------------------------------
app_src = (REPO / "backend" / "src" / "routes" / "health.routes.js").read_text(encoding="utf-8")
nginx_src = (REPO / "frontend" / "nginx.conf").read_text(encoding="utf-8")
for doc in by_kind.get("Deployment", []):
    for c in pod_spec(doc)["containers"]:
        for pname in ("readinessProbe", "livenessProbe"):
            probe = c.get(pname) or {}
            path = (probe.get("httpGet") or {}).get("path")
            if not path:
                continue
            if path.startswith("/api/health"):
                route = path[len("/api/health"):].strip("/") or ""
                pattern = r"router\.get\(\s*'%s'" % ("/" + route if route else "/")
                check("probes", f"{doc['metadata']['name']} probe route {path} exists in backend",
                      bool(re.search(pattern, app_src)), path)
            else:
                check("probes", f"{doc['metadata']['name']} probe route {path} exists in nginx.conf",
                      re.search(r"location\s*=\s*%s\b" % re.escape(path), nginx_src) is not None,
                      path)

# ---------------------------------------------------------------------------
# 11. Nginx: static routing + legacy /uploads replacement
# ---------------------------------------------------------------------------
nginx_src = (REPO / "frontend" / "nginx.conf").read_text(encoding="utf-8")
check("nginx", "nginx.conf braces balanced",
      nginx_src.count("{") == nginx_src.count("}"),
      f"{nginx_src.count('{')} open / {nginx_src.count('}')} close")
check("nginx", "no reverse-proxy to backend /uploads/ remains",
      "proxy_pass http://backend:5000/uploads/" not in nginx_src)
check("nginx", "legacy /uploads/ location kept as explicit 404 (SPA fallback not used)",
      bool(re.search(r"location\s+/uploads/\s*\{[^}]*return\s+404\s*;", nginx_src, re.S)))
check("nginx", "API reverse proxy to backend:5000/api/ intact",
      "proxy_pass http://backend:5000/api/;" in nginx_src)
check("nginx", "health endpoint /healthz intact",
      bool(re.search(r"location\s*=\s*/healthz\b", nginx_src)))
check("nginx", "SPA fallback (try_files ... /index.html) intact",
      "try_files $uri $uri/ /index.html" in nginx_src)
check("nginx", "hashed asset long-cache intact", "location /assets/" in nginx_src)
m = re.search(r"client_max_body_size\s+(\d+)([kKmMgG]?)", nginx_src)
max_mb_cfg = int(config.get("MAX_FILE_SIZE_MB", "15"))
if m:
    value = int(m.group(1)) * {"k": 1 / 1024, "m": 1, "g": 1024}.get(m.group(2).lower(), 1)
    check("nginx", f"client_max_body_size >= MAX_FILE_SIZE_MB ({max_mb_cfg})",
          value >= max_mb_cfg, f"{m.group(0)}")
else:
    check("nginx", "client_max_body_size set (proxy would 413 uploads)", False)

# ---------------------------------------------------------------------------
# 12. Image build context / Dockerfile readiness
# ---------------------------------------------------------------------------
root_di = REPO / ".dockerignore"
check("build-context", "root .dockerignore exists (frontend context is the repo root)",
      root_di.is_file())
if root_di.is_file():
    entries = {line.strip() for line in root_di.read_text(encoding="utf-8").splitlines()
               if line.strip() and not line.strip().startswith("#")}
    for required in (".env", "node_modules", "private-prescription-uploads",
                     "uploads", "backend", "paddleocr-service", ".git"):
        check("build-context", f"root .dockerignore excludes '{required}'", required in entries)

backend_di = (REPO / "backend" / ".dockerignore").read_text(encoding="utf-8")
backend_entries = {l.strip().rstrip("/") for l in backend_di.splitlines()
                   if l.strip() and not l.strip().startswith("#")}
for required in ("node_modules", "private-prescription-uploads", ".pgdata", ".env"):
    check("build-context", f"backend .dockerignore excludes '{required}'",
          required in backend_entries, f"entries={sorted(backend_entries)}")

check("build-context", "backend image creates both storage roots for UID 1001",
      "mkdir -p /data/uploads /data/private-prescription-uploads" in backend_df)
check("build-context", "backend image uses lockfile-based npm ci",
      "npm ci --omit=dev" in backend_df and "package-lock.json" in backend_df)
check("build-context", "frontend image builds from nginx-unprivileged (non-root base)",
      "nginxinc/nginx-unprivileged" in frontend_df)
check("build-context", "frontend build stage uses lockfile-based npm ci",
      "npm ci" in frontend_df)
for arg in ("VITE_API_BASE_URL", "VITE_KEYCLOAK_URL", "VITE_KEYCLOAK_REALM",
            "VITE_KEYCLOAK_CLIENT_ID"):
    check("build-context", f"frontend Dockerfile declares build ARG {arg}",
          bool(re.search(r"^ARG\s+%s\b" % arg, frontend_df, re.M)))

compose_src = (REPO / "docker-compose.yml").read_text(encoding="utf-8")
for arg in ("VITE_API_BASE_URL", "VITE_KEYCLOAK_URL", "VITE_KEYCLOAK_REALM",
            "VITE_KEYCLOAK_CLIENT_ID"):
    check("build-context", f"docker-compose forwards build arg {arg}",
          bool(re.search(r"^\s+%s:" % arg, compose_src, re.M)))
check("build-context", "docker-compose mounts PRIVATE_STORAGE_DIR volume",
      "PRIVATE_STORAGE_DIR: /data/private-prescription-uploads" in compose_src and
      "private_uploads:/data/private-prescription-uploads" in compose_src)

# ---------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------
width = max(len(name) for _, name, _, _ in results)
current = None
fails = 0
for category, name, status, detail in results:
    if category != current:
        current = category
        print(f"\n== {category.upper()} ==")
    line = f"  [{status}] {name.ljust(width)}"
    if detail:
        line += f"  ({detail})"
    print(line)
    if status == "FAIL":
        fails += 1

print(f"\nTOTAL: {len(results)} checks, {len(results) - fails} PASS, {fails} FAIL")
print("RESULT:", "ALL_CHECKS_PASS" if fails == 0 else "CHECKS_FAILED")
sys.exit(0 if fails == 0 else 1)

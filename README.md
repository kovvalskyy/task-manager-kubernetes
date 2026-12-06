# Task Manager on Kubernetes

[Polski](README.pl.md)

A task management application backed by PostgreSQL. The project demonstrates Traefik routing and traffic switching between two backend deployments that share a database.

![Task list showing three priorities and one completed task](docs/screenshots/task-list.png)

## Context and contribution

University coursework project on cloud technologies. The author built the task API and frontend, configured PostgreSQL and blue/green routing through Traefik on Kubernetes, and set up image publication with GitHub Actions.

## Features

- Create tasks with priorities, mark them complete, and remove them from the list.
- Access the API under `/api`. The `/health` readiness probe checks PostgreSQL connectivity and the `/live` liveness probe checks that the process responds.
- Route traffic to the `blue` backend by default. After deploying and checking `green`, update the Service selector to switch traffic and then roll back to `blue`.

## Technology

- **HTML and JavaScript served by Nginx** power the frontend. **Node.js and PostgreSQL** handle the API and data storage.
- **Docker and Kubernetes** run the components. A **PersistentVolumeClaim** provides persistent storage for PostgreSQL.
- **Traefik** routes frontend and backend requests. Its middleware strips the `/api` prefix before forwarding requests to the backend.
- **GitHub Actions** builds and publishes images to GitHub Container Registry (GHCR).

## Run on a kind cluster

You need Docker, `kind`, `kubectl`, and Helm. Run these commands in PowerShell from the project directory. Use the images from GHCR or build them locally.

### Cluster and Traefik

```powershell
kind create cluster --name task-manager --image kindest/node:v1.35.0 --wait 120s
kubectl config current-context

helm repo add traefik https://traefik.github.io/charts
helm repo update
helm upgrade --install traefik traefik/traefik --version 43.1.0 --namespace traefik --create-namespace --set service.spec.type=ClusterIP --set providers.kubernetesCRD.enabled=true --wait
```

The expected kubectl context is `kind-task-manager`. Run the remaining commands in the default namespace of this cluster.

### PostgreSQL

```powershell
Copy-Item k8s/postgres/secret.yaml.example k8s/postgres/secret.yaml
```

Set your own password in `stringData.POSTGRES_PASSWORD` in `k8s/postgres/secret.yaml` before starting PostgreSQL. Git ignores this file. If you reuse an existing volume, changing the Secret alone does not update the PostgreSQL password.

```powershell
kubectl apply -f k8s/postgres/secret.yaml
kubectl apply -f k8s/postgres/configmap.yaml -f k8s/postgres/pvc.yaml -f k8s/postgres/service.yaml -f k8s/postgres/deployment.yaml
kubectl rollout status deployment/postgres --timeout=120s
```

### Backend and frontend

Choose one deployment method. The GHCR manifests reference the `linux/amd64` images from the `v2.0.0` release in `kovvalskyy/task-manager-kubernetes`. Use the local build instructions for a different architecture, a fork, or unpublished images.

**GHCR images**

```powershell
kubectl apply -f k8s/backend/deployment.yaml -f k8s/frontend/deployment.yaml
```

**Locally built images**

```powershell
docker build --build-arg APP_VARIANT=blue -t task-manager-backend:local-blue ./app/backend
docker build --build-arg APP_VARIANT=green -t task-manager-backend:local-green ./app/backend
docker build -t task-manager-frontend:local ./app/frontend
kind load docker-image task-manager-backend:local-blue task-manager-backend:local-green task-manager-frontend:local --name task-manager

kubectl set image -f k8s/backend/deployment.yaml backend=task-manager-backend:local-blue --local -o yaml | kubectl apply -f -
kubectl set image -f k8s/frontend/deployment.yaml frontend=task-manager-frontend:local --local -o yaml | kubectl apply -f -
```

Apply the Services and routing configuration, then check the Deployments.

```powershell
kubectl apply -f k8s/backend/service.yaml -f k8s/frontend/service.yaml -f k8s/ingress/traefik.yaml
kubectl rollout status deployment/backend-blue --timeout=120s
kubectl rollout status deployment/frontend --timeout=120s
kubectl get ingressroute app-ingress
```

Start port forwarding and leave this terminal open.

```powershell
kubectl -n traefik port-forward service/traefik 8080:80
```

Open the application and check that `/api/health` returns `status: ok`, `database: connected`, and `variant: blue`. If port `8080` is in use, change the first port number in the command and use it in the URL. [Application](http://localhost:8080/) · [Backend health](http://localhost:8080/api/health)

## Demo

Add a sample task in the browser while `blue` is active. Open a second terminal in the project directory with the same cluster context and deploy `green` using one of these image sources.

**GHCR image**

```powershell
kubectl apply -f k8s/backend/deployment-green.yaml
```

**Locally built image**

```powershell
kubectl set image -f k8s/backend/deployment-green.yaml backend=task-manager-backend:local-green --local -o yaml | kubectl apply -f -
```

Wait for `green` to become ready, then switch the Service.

```powershell
kubectl rollout status deployment/backend-green --timeout=120s
kubectl set selector service/backend-service 'app=backend,version=green'
```

Refresh `/api/health` and check that `variant` is now `green`. Refresh the task list and mark the task complete. Switch back to `blue`.

```powershell
kubectl set selector service/backend-service 'app=backend,version=blue'
```

Refresh `/api/health` and confirm `variant: blue`. Refresh the task list. The task should still be marked complete. Click **Usuń** (Delete) to remove it.

Both backend images in a release are built from the same commit. They carry separate tags and report their variant at `/api/health`. Task data is stored in the shared PostgreSQL database.

![kubectl output and health responses during the blue to green switch and rollback](docs/screenshots/blue-green-switch.png)

## Tests

Run the deployment test from the project directory with Node.js, Docker, `kind`, `kubectl`, and Helm.

```powershell
node --test test/blue-green.test.mjs
```

The test builds the local images and starts a temporary kind cluster with its own kubeconfig. It creates a task through Traefik on `blue`, switches to `green`, marks the task complete, then verifies on `blue` that the change was preserved. The test removes its cluster after the run.

## Publish images to GHCR

The [publishing workflow](.github/workflows/ci.yml) uses `GITHUB_TOKEN` provided by GitHub Actions. Changes on `main` publish the `main-blue`, `main-green`, and `main` tags. The `v2.0.0` release provides the images referenced by the manifests.

| Component | Release image |
| --- | --- |
| Backend `blue` | `ghcr.io/kovvalskyy/task-manager-kubernetes/backend:v2.0.0-blue` |
| Backend `green` | `ghcr.io/kovvalskyy/task-manager-kubernetes/backend:v2.0.0-green` |
| Frontend | `ghcr.io/kovvalskyy/task-manager-kubernetes/frontend:v2.0.0` |

Publishing a GitHub Release from `main` triggers the image publishing workflow for that tag. In **Actions**, check that all three jobs in **Publish images to GHCR** succeed for the release. Set the `backend` and `frontend` packages to **Public** to allow anonymous pulls. [Create a release](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository) · [Package visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)

When publishing from another account or repository, update the `image` field in all three manifests. The workflow derives the registry paths from the repository that runs it.

- [Blue backend deployment](k8s/backend/deployment.yaml)
- [Green backend deployment](k8s/backend/deployment-green.yaml)
- [Frontend deployment](k8s/frontend/deployment.yaml)

# Task Manager na Kubernetes

[English](README.md)

Aplikacja do zarządzania zadaniami z trwałym zapisem w PostgreSQL. Projekt pokazuje routing przez Traefik i przełączanie ruchu między dwoma wdrożeniami backendu korzystającymi ze wspólnej bazy.

![Lista zadań z trzema priorytetami i jednym zadaniem oznaczonym jako wykonane](docs/screenshots/task-list.png)

## Kontekst i wkład

Projekt uczelniany z technologii chmurowych. Wkład autora obejmował API i interfejs zadań, konfigurację PostgreSQL i przełączania blue/green przez Traefik na Kubernetes oraz publikację obrazów przez GitHub Actions.

## Co robi aplikacja

- Dodaje zadania z priorytetem, pozwala oznaczyć je jako wykonane i usuwać je z listy.
- Udostępnia API pod `/api`. Sonda gotowości `/health` sprawdza połączenie z PostgreSQL, a sonda żywotności `/live` sprawdza, czy proces odpowiada.
- Domyślnie kieruje ruch do backendu `blue`. Po wdrożeniu i sprawdzeniu `green` można przełączyć selektor usługi, a następnie wrócić do `blue`.

## Technologie

- **HTML i JavaScript w Nginx** obsługują frontend. **Node.js i PostgreSQL** obsługują API i dane.
- **Docker i Kubernetes** uruchamiają komponenty, a **PVC** zapewnia trwałe miejsce na dane PostgreSQL.
- **Traefik** rozdziela ruch między frontend i backend. Middleware usuwa prefiks `/api` przed wysłaniem żądania do backendu.
- **GitHub Actions** buduje i publikuje obrazy w GitHub Container Registry (GHCR).

## Uruchomienie na klastrze kind

Potrzebujesz Dockera, `kind`, `kubectl` i Helm. Uruchom polecenia w PowerShellu z katalogu projektu. Możesz użyć obrazów z GHCR lub zbudować je lokalnie.

### Klaster i Traefik

```powershell
kind create cluster --name task-manager --image kindest/node:v1.35.0 --wait 120s
kubectl config current-context

helm repo add traefik https://traefik.github.io/charts
helm repo update
helm upgrade --install traefik traefik/traefik --version 43.1.0 --namespace traefik --create-namespace --set service.spec.type=ClusterIP --set providers.kubernetesCRD.enabled=true --wait
```

Oczekiwany kontekst to `kind-task-manager`. Uruchom kolejne polecenia w domyślnej przestrzeni nazw tego klastra.

### PostgreSQL

```powershell
Copy-Item k8s/postgres/secret.yaml.example k8s/postgres/secret.yaml
```

W `k8s/postgres/secret.yaml` wpisz własne hasło w `stringData.POSTGRES_PASSWORD` przed pierwszym startem bazy. Plik jest ignorowany przez Git. Przy istniejącym wolumenie zmiana samego sekretu nie zmieni hasła w PostgreSQL.

```powershell
kubectl apply -f k8s/postgres/secret.yaml
kubectl apply -f k8s/postgres/configmap.yaml -f k8s/postgres/pvc.yaml -f k8s/postgres/service.yaml -f k8s/postgres/deployment.yaml
kubectl rollout status deployment/postgres --timeout=120s
```

### Backend i frontend

Wybierz jeden sposób wdrożenia. Manifesty GHCR wskazują obrazy `linux/amd64` z wydania `v2.0.0` w `kovvalskyy/task-manager-kubernetes`. Na innej architekturze, we własnym forku lub przed publikacją obrazów możesz użyć instrukcji lokalnej.

**Obrazy z GHCR**

```powershell
kubectl apply -f k8s/backend/deployment.yaml -f k8s/frontend/deployment.yaml
```

**Obrazy zbudowane lokalnie**

```powershell
docker build --build-arg APP_VARIANT=blue -t task-manager-backend:local-blue ./app/backend
docker build --build-arg APP_VARIANT=green -t task-manager-backend:local-green ./app/backend
docker build -t task-manager-frontend:local ./app/frontend
kind load docker-image task-manager-backend:local-blue task-manager-backend:local-green task-manager-frontend:local --name task-manager

kubectl set image -f k8s/backend/deployment.yaml backend=task-manager-backend:local-blue --local -o yaml | kubectl apply -f -
kubectl set image -f k8s/frontend/deployment.yaml frontend=task-manager-frontend:local --local -o yaml | kubectl apply -f -
```

Następnie zastosuj usługi i routing, po czym sprawdź stan wdrożeń.

```powershell
kubectl apply -f k8s/backend/service.yaml -f k8s/frontend/service.yaml -f k8s/ingress/traefik.yaml
kubectl rollout status deployment/backend-blue --timeout=120s
kubectl rollout status deployment/frontend --timeout=120s
kubectl get ingressroute app-ingress
```

Uruchom przekierowanie portu i zostaw ten terminal otwarty.

```powershell
kubectl -n traefik port-forward service/traefik 8080:80
```

Otwórz aplikację i sprawdź, czy `/api/health` zwraca `status: ok`, `database: connected` i `variant: blue`. Jeśli port `8080` jest już używany, zmień w poleceniu pierwszy numer portu i użyj go w adresie. [Aplikacja](http://localhost:8080/) · [Stan backendu](http://localhost:8080/api/health)

## Scenariusz demo

Dodaj zadanie testowe w przeglądarce przy aktywnym backendzie `blue`. W drugim terminalu, w katalogu projektu i z tym samym kontekstem klastra, wdróż `green` z wybranego źródła obrazu.

**Obraz z GHCR**

```powershell
kubectl apply -f k8s/backend/deployment-green.yaml
```

**Obraz zbudowany lokalnie**

```powershell
kubectl set image -f k8s/backend/deployment-green.yaml backend=task-manager-backend:local-green --local -o yaml | kubectl apply -f -
```

Poczekaj na gotowość `green` i przełącz usługę.

```powershell
kubectl rollout status deployment/backend-green --timeout=120s
kubectl set selector service/backend-service 'app=backend,version=green'
```

Odśwież `/api/health` i sprawdź, czy `variant` zmienił się na `green`. Odśwież listę zadań w przeglądarce i oznacz zadanie jako wykonane. Następnie wróć na `blue`.

```powershell
kubectl set selector service/backend-service 'app=backend,version=blue'
```

Odśwież `/api/health` i potwierdź `variant: blue`. Po odświeżeniu listy zadanie powinno nadal być oznaczone jako wykonane. Możesz je teraz usunąć przyciskiem **Usuń**.

Oba obrazy backendu w wydaniu powstają z tego samego commita. Mają osobne tagi i zwracają swój wariant w `/api/health`, a dane pozostają w tej samej bazie PostgreSQL.

![Wynik poleceń kubectl i odpowiedzi /api/health podczas przełączenia blue → green → blue](docs/screenshots/blue-green-switch.png)

## Testy

Uruchom test wdrożenia w katalogu projektu. Potrzebujesz Node.js, Dockera, `kind`, `kubectl` i Helm.

```powershell
node --test test/blue-green.test.mjs
```

Test buduje lokalne obrazy i uruchamia tymczasowy klaster kind z własnym kubeconfigiem. Przez Traefik tworzy zadanie na `blue`, przełącza ruch na `green`, oznacza zadanie jako wykonane i sprawdza po powrocie na `blue`, czy zmiana została zapisana. Po zakończeniu usuwa swój klaster.

## Publikacja obrazów w GHCR

[Workflow publikacji](.github/workflows/ci.yml) korzysta z `GITHUB_TOKEN` udostępnianego przez GitHub Actions. Zmiany na `main` publikują tagi `main-blue`, `main-green` i `main`. Wydanie `v2.0.0` publikuje obrazy używane przez manifesty.

| Komponent | Obraz wydania |
| --- | --- |
| Backend `blue` | `ghcr.io/kovvalskyy/task-manager-kubernetes/backend:v2.0.0-blue` |
| Backend `green` | `ghcr.io/kovvalskyy/task-manager-kubernetes/backend:v2.0.0-green` |
| Frontend | `ghcr.io/kovvalskyy/task-manager-kubernetes/frontend:v2.0.0` |

Aby opublikować obrazy wydania, opublikuj GitHub Release z nowym tagiem `v2.0.0` wskazującym `main`. W zakładce **Actions** sprawdź, czy wszystkie trzy zadania `Publish images to GHCR` zakończyły się powodzeniem dla tego wydania. W ustawieniach pakietów `backend` i `frontend` wybierz widoczność **Public**, jeśli obrazy mają być dostępne bez logowania. [Tworzenie wydania](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository) · [Widoczność pakietów na GitHubie](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)

W przypadku publikacji z innego konta lub repozytorium dopasuj pole `image` w trzech manifestach. Workflow wyznacza adresy na podstawie repozytorium, z którego jest uruchamiany.

- [Wdrożenie backendu blue](k8s/backend/deployment.yaml)
- [Wdrożenie backendu green](k8s/backend/deployment-green.yaml)
- [Wdrożenie frontendu](k8s/frontend/deployment.yaml)

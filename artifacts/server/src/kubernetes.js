'use strict';

let k8s;
try { k8s = require('@kubernetes/client-node'); } catch { k8s = null; }

// Build a k8s client from stored kubeconfig string
function buildClients(kubeconfigStr, context) {
  if (!k8s) throw new Error('@kubernetes/client-node not installed');
  const kc = new k8s.KubeConfig();
  if (kubeconfigStr) {
    kc.loadFromString(kubeconfigStr);
  } else {
    kc.loadFromDefault();
  }
  if (context) {
    kc.setCurrentContext(context);
  }
  return {
    core: kc.makeApiClient(k8s.CoreV1Api),
    apps: kc.makeApiClient(k8s.AppsV1Api),
    batch: kc.makeApiClient(k8s.BatchV1Api),
    autoscaling: kc.makeApiClient(k8s.AutoscalingV2Api),
    networking: kc.makeApiClient(k8s.NetworkingV1Api),
    kc,
  };
}

function mapPod(pod) {
  const phase = pod.status?.phase || 'Unknown';
  const containerStatuses = pod.status?.containerStatuses || [];
  let status = phase;
  let restartCount = 0;

  containerStatuses.forEach(cs => {
    restartCount += cs.restartCount || 0;
    if (cs.state?.waiting?.reason) {
      status = cs.state.waiting.reason;
    }
  });

  const containers = (pod.spec?.containers || []).map((c, i) => {
    const cs = containerStatuses[i] || {};
    return {
      name: c.name,
      image: c.image,
      ready: cs.ready || false,
      state: cs.state?.running ? 'running' : cs.state?.waiting ? 'waiting' : 'terminated',
      restartCount: cs.restartCount || 0,
    };
  });

  const cpuLimitStr = pod.spec?.containers?.[0]?.resources?.limits?.cpu;
  const memLimitStr = pod.spec?.containers?.[0]?.resources?.limits?.memory;

  const podName = pod.metadata?.name || 'unknown';
  const podNs   = pod.metadata?.namespace || 'default';
  return {
    id: `${podNs}/${podName}`,
    name: podName,
    namespace: podNs,
    status,
    restart_count: restartCount,
    containers,
    created_at: pod.metadata?.creationTimestamp || new Date().toISOString(),
    node: pod.spec?.nodeName || '',
    labels: pod.metadata?.labels || {},
    cpu_limit: parseCpu(cpuLimitStr),
    memory_limit: parseMem(memLimitStr),
  };
}

function parseCpu(s) {
  if (!s) return undefined;
  if (s.endsWith('m')) return parseFloat(s) / 1000;
  return parseFloat(s) || undefined;
}

function parseMem(s) {
  if (!s) return undefined;
  if (s.endsWith('Mi')) return Math.round(parseFloat(s));
  if (s.endsWith('Gi')) return Math.round(parseFloat(s) * 1024);
  if (s.endsWith('Ki')) return Math.round(parseFloat(s) / 1024);
  return parseFloat(s) || undefined;
}

async function getPods(kubeconfig, context, namespace) {
  const { core } = buildClients(kubeconfig, context);
  const res = namespace
    ? await core.listNamespacedPod({ namespace })
    : await core.listPodForAllNamespaces();
  const pods = res.items || [];
  return pods.map(mapPod);
}

async function getPodLogs(kubeconfig, context, namespace, podName, container) {
  const { core } = buildClients(kubeconfig, context);
  const opts = { name: podName, namespace: namespace || 'default', tailLines: 200 };
  if (container) opts.container = container;
  const res = await core.readNamespacedPodLog(opts);
  return typeof res === 'string' ? res : JSON.stringify(res);
}

async function restartPod(kubeconfig, context, namespace, podName) {
  const { core } = buildClients(kubeconfig, context);
  await core.deleteNamespacedPod({ name: podName, namespace: namespace || 'default' });
  return { message: `Pod ${podName} deleted — Kubernetes will restart it automatically` };
}

async function deletePod(kubeconfig, context, namespace, podName) {
  const { core } = buildClients(kubeconfig, context);
  await core.deleteNamespacedPod({
    name: podName,
    namespace: namespace || 'default',
    body: { gracePeriodSeconds: 0 },
  });
  return { message: `Pod ${podName} force-deleted` };
}

async function scaleDeployment(kubeconfig, context, namespace, deploymentName, replicas) {
  const { apps } = buildClients(kubeconfig, context);
  const patch = { spec: { replicas } };
  await apps.patchNamespacedDeployment({
    name: deploymentName,
    namespace: namespace || 'default',
    body: patch,
    headers: { 'Content-Type': 'application/strategic-merge-patch+json' },
  });
  return { message: `Scaled ${deploymentName} to ${replicas} replicas` };
}

async function getClusterSummary(kubeconfig, context) {
  const { core, apps } = buildClients(kubeconfig, context);
  const [nodesRes, podsRes] = await Promise.all([
    core.listNode().catch(() => ({ items: [] })),
    core.listPodForAllNamespaces().catch(() => ({ items: [] })),
  ]);
  const nodes = nodesRes.items || [];
  const pods  = podsRes.items  || [];

  const running = pods.filter(p => p.status?.phase === 'Running').length;
  const failed  = pods.filter(p =>
    p.status?.phase === 'Failed' ||
    p.status?.containerStatuses?.some(cs => cs.state?.waiting?.reason === 'CrashLoopBackOff')
  ).length;

  const readyNodes = nodes.filter(n =>
    n.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True')
  ).length;

  return {
    totalNodes: nodes.length,
    readyNodes,
    totalPods: pods.length,
    runningPods: running,
    failedPods: failed,
    pendingPods: pods.filter(p => p.status?.phase === 'Pending').length,
    namespaces: [...new Set(pods.map(p => p.metadata?.namespace).filter(Boolean))],
  };
}

async function getNamespaces(kubeconfig, context) {
  const { core } = buildClients(kubeconfig, context);
  const res = await core.listNamespace();
  return (res.items || []).map(n => n.metadata?.name).filter(Boolean);
}

async function getDeployments(kubeconfig, context, namespace) {
  const { apps } = buildClients(kubeconfig, context);
  const res = namespace
    ? await apps.listNamespacedDeployment({ namespace })
    : await apps.listDeploymentForAllNamespaces();
  return (res.items || []).map(d => ({
    name: d.metadata?.name,
    namespace: d.metadata?.namespace || 'default',
    replicas: d.spec?.replicas || 0,
    readyReplicas: d.status?.readyReplicas || 0,
    availableReplicas: d.status?.availableReplicas || 0,
    image: d.spec?.template?.spec?.containers?.[0]?.image || '',
    age: d.metadata?.creationTimestamp || new Date().toISOString(),
    labels: d.metadata?.labels || {},
  }));
}

async function getStatefulSets(kubeconfig, context, namespace) {
  const { apps } = buildClients(kubeconfig, context);
  const res = namespace
    ? await apps.listNamespacedStatefulSet({ namespace })
    : await apps.listStatefulSetForAllNamespaces();
  return (res.items || []).map(s => ({
    name: s.metadata?.name,
    namespace: s.metadata?.namespace || 'default',
    replicas: s.spec?.replicas || 0,
    readyReplicas: s.status?.readyReplicas || 0,
    storageClass: s.spec?.volumeClaimTemplates?.[0]?.spec?.storageClassName || '',
    age: s.metadata?.creationTimestamp || new Date().toISOString(),
  }));
}

async function getDaemonSets(kubeconfig, context, namespace) {
  const { apps } = buildClients(kubeconfig, context);
  const res = namespace
    ? await apps.listNamespacedDaemonSet({ namespace })
    : await apps.listDaemonSetForAllNamespaces();
  return (res.items || []).map(d => ({
    name: d.metadata?.name,
    namespace: d.metadata?.namespace || 'default',
    desiredNumberScheduled: d.status?.desiredNumberScheduled || 0,
    numberReady: d.status?.numberReady || 0,
    age: d.metadata?.creationTimestamp || new Date().toISOString(),
  }));
}

async function getServices(kubeconfig, context, namespace) {
  const { core } = buildClients(kubeconfig, context);
  const res = namespace
    ? await core.listNamespacedService({ namespace })
    : await core.listServiceForAllNamespaces();
  return (res.items || []).map(s => ({
    name: s.metadata?.name,
    namespace: s.metadata?.namespace || 'default',
    type: s.spec?.type || 'ClusterIP',
    clusterIP: s.spec?.clusterIP || '',
    port: s.spec?.ports?.[0]?.port,
    age: s.metadata?.creationTimestamp || new Date().toISOString(),
  }));
}

async function getIngresses(kubeconfig, context, namespace) {
  const { networking } = buildClients(kubeconfig, context);
  const res = namespace
    ? await networking.listNamespacedIngress({ namespace })
    : await networking.listIngressForAllNamespaces();
  return (res.items || []).map(i => ({
    name: i.metadata?.name,
    namespace: i.metadata?.namespace || 'default',
    host: i.spec?.rules?.[0]?.host || '',
    tls: (i.spec?.tls?.length || 0) > 0,
    age: i.metadata?.creationTimestamp || new Date().toISOString(),
  }));
}

async function getJobs(kubeconfig, context, namespace) {
  const { batch } = buildClients(kubeconfig, context);
  const res = namespace
    ? await batch.listNamespacedJob({ namespace })
    : await batch.listJobForAllNamespaces();
  return (res.items || []).map(j => ({
    name: j.metadata?.name,
    namespace: j.metadata?.namespace || 'default',
    status: j.status?.completionTime ? 'Complete' : j.status?.failed ? 'Failed' : 'Active',
    completions: j.status?.succeeded || 0,
    age: j.metadata?.creationTimestamp || new Date().toISOString(),
  }));
}

async function getConfigMaps(kubeconfig, context, namespace) {
  const { core } = buildClients(kubeconfig, context);
  const res = namespace
    ? await core.listNamespacedConfigMap({ namespace })
    : await core.listConfigMapForAllNamespaces();
  return (res.items || [])
    .filter(cm => !cm.metadata?.namespace?.startsWith('kube-'))
    .map(cm => ({
      name: cm.metadata?.name,
      namespace: cm.metadata?.namespace || 'default',
      keys: Object.keys(cm.data || {}).length,
      age: cm.metadata?.creationTimestamp || new Date().toISOString(),
    }));
}

async function getSecrets(kubeconfig, context, namespace) {
  const { core } = buildClients(kubeconfig, context);
  const res = namespace
    ? await core.listNamespacedSecret({ namespace })
    : await core.listSecretForAllNamespaces();
  return (res.items || [])
    .filter(s => !s.metadata?.namespace?.startsWith('kube-') && s.type !== 'kubernetes.io/service-account-token')
    .map(s => ({
      name: s.metadata?.name,
      namespace: s.metadata?.namespace || 'default',
      type: s.type,
      keys: Object.keys(s.data || {}).length,
      age: s.metadata?.creationTimestamp || new Date().toISOString(),
    }));
}

async function getPodEvents(kubeconfig, context, namespace, podName) {
  const { core } = buildClients(kubeconfig, context);
  const res = await core.listNamespacedEvent({ namespace: namespace || 'default' });
  return (res.items || [])
    .filter(e => e.involvedObject?.name === podName)
    .map(e => ({
      type:       e.type,
      reason:     e.reason,
      message:    e.message,
      count:      e.count || 1,
      first_time: e.firstTimestamp || null,
      last_time:  e.lastTimestamp  || null,
    }));
}

async function getHPA(kubeconfig, context, namespace) {
  const { autoscaling } = buildClients(kubeconfig, context);
  const res = namespace
    ? await autoscaling.listNamespacedHorizontalPodAutoscaler({ namespace })
    : await autoscaling.listHorizontalPodAutoscalerForAllNamespaces();
  return (res.items || []).map(h => ({
    name: h.metadata?.name,
    namespace: h.metadata?.namespace || 'default',
    minReplicas: h.spec?.minReplicas || 1,
    maxReplicas: h.spec?.maxReplicas || 10,
    currentReplicas: h.status?.currentReplicas || 0,
    targetCPU: h.spec?.metrics?.[0]?.resource?.target?.averageUtilization || 70,
    currentCPU: h.status?.currentMetrics?.[0]?.resource?.current?.averageUtilization || 0,
    age: h.metadata?.creationTimestamp || new Date().toISOString(),
  }));
}

module.exports = {
  getPods, getPodLogs, getPodEvents, restartPod, deletePod, scaleDeployment,
  getClusterSummary, getNamespaces,
  getDeployments, getStatefulSets, getDaemonSets,
  getServices, getIngresses, getJobs,
  getConfigMaps, getSecrets, getHPA,
};

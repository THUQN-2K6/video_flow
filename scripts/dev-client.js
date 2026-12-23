const revision = document.currentScript.dataset.revision;
const changes = new EventSource('/__dev/changes');

changes.onmessage = ({ data }) => {
  if (data === revision) return;
  changes.close();
  location.reload();
};

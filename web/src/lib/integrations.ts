// Inventory matches are suggestions. A package receipt cannot prove runtime health.
export const integrations = [
  ['Tacview','Debrief','Record a short private sortie. Verify the recording opens and check coalition disclosure before enabling any upload.'],
  ['LotAtC','GCI','Test controller access for both coalitions. Confirm fog and disconnect behavior before opening access.'],
  ['Olympus','Mission control','Test the operator role on a copy of the mission. Verify spawn permissions and cleanup after restart.'],
  ['DCS-gRPC','Automation','Check the event stream against the hook on an isolated host. Keep command access disabled during evaluation.'],
  ['DSMC','Persistence','Choose one save authority. Restore a checkpoint on a copy and compare unit identities before enabling rotation.'],
  ['Liberation','Campaign','Import a generated mission offline. Retain the campaign save and verify results against the generator.'],
  ['Retribution','Campaign','Keep campaign saves separate. Rehearse a full turn and recovery with a matching generator release.'],
  ['DCS Web Editor','Authoring','Round-trip a copy. Compare scripts, slots and weather before replacing a mission.'],
  ['SRS','Voice','Check team isolation and radio access. Stop voice independently and verify DCS stays available.'],
] as const;
export function matchesIntegration(display:string, name:string) {
  const normalize=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const key=normalize(display);
  return (' '+normalize(name)+' ').includes(' '+key+' ') ||
    (' '+normalize(name)+' ').includes(' '+key.replaceAll(' ','')+' ');
}

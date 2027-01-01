// Workbench wiring: the first, automatic open belongs to the document it was made for.
// While it is being made, a document that replaces the starting one stops it and keeps the address as it is.
// Afterwards every open is someone's own choice and is always admitted.
export const needs=['ownerWorkbenchAdmitted'];
export const writes=['ownerWorkbenchAdmitted'];
export const hooks=['allowFirstOpen','address','firstOpenSettled'];
export function install(page){
  return {
    allowFirstOpen:()=>page.ownerWorkbenchAdmitted(),
    address:()=>page.ownerWorkbenchAdmitted(),
    firstOpenSettled(){page.ownerWorkbenchAdmitted=()=>true;},
  };
}

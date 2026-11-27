// Escribir sobre un PDF: rellenar formularios, poner fecha, marcar casillas.
import { editorTool } from '../editor.js';

export default editorTool({ id: 'escribir', title: 'Escribir en el PDF', desc: 'Rellenar formularios, poner fecha o marcar ✓', iconName: 'texto', color: '#0f9d8a', start: 'texto' });

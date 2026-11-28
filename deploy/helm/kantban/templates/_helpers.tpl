{{- define "kantban.name" -}}
{{- .Release.Name | trunc 50 | trimSuffix "-" -}}
{{- end -}}

{{- define "kantban.labels" -}}
app.kubernetes.io/name: kantban
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "kantban.selector" -}}
app.kubernetes.io/name: kantban
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "kantban.secret" -}}
{{- if .Values.admin.existingSecret -}}{{ .Values.admin.existingSecret }}{{- else -}}{{ include "kantban.name" . }}{{- end -}}
{{- end -}}
